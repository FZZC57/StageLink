import { randomUUID } from 'node:crypto';
import type {
  Activity,
  BusinessEvent,
  Session,
  Snapshot,
  Station,
  StaffMember,
  Task,
} from '@stagelink/contracts';
import type { Store } from '../persistence/store.js';
import { DomainError, forbidden } from '../domain/errors.js';

const activityColumns = "id,name,type AS kind,location,NULLIF(starts_at,'') AS startsAt,description";
const stationColumns = `id,activity_id AS activityId,name,description,readiness,note,
  issue_reported_by AS issueReportedBy,issue_reported_at AS issueReportedAt`;

export function requireManager(session: Session) {
  if (session.role !== 'manager') throw forbidden();
}

export function requireActivity(db: Store, session: Session, activityId: string) {
  const activity = db.one<Activity & { ownerId: string }>(
    'SELECT ' + activityColumns + ',owner_id AS ownerId FROM activities WHERE id=?',
    activityId,
  );
  if (
    !activity ||
    (session.role === 'manager'
      ? activity.ownerId !== session.actorId
      : session.activityId !== activityId)
  )
    throw forbidden();
}

export function requireStation(db: Store, activityId: string, stationId: string) {
  const station = db.one<Station>(
    'SELECT ' + stationColumns + ' FROM stations WHERE id=? AND activity_id=? AND removed_at IS NULL',
    stationId,
    activityId,
  );
  if (!station) throw forbidden();
  return station;
}

export function recordEvent(
  db: Store,
  activityId: string,
  stationId: string | null,
  type: string,
  summary: string,
  now: number,
  commandId?: string,
): BusinessEvent {
  const seq = db.one<{ seq: number }>(
    'UPDATE activities SET seq=seq+1 WHERE id=? RETURNING seq',
    activityId,
  )!.seq;
  const event = {
    eventId: randomUUID(),
    activityId,
    seq,
    serverTime: now,
    type,
    payload: { stationId, summary, commandId },
  };
  db.run(
    'INSERT INTO events VALUES(?,?,?,?,?,?,?)',
    event.eventId,
    activityId,
    seq,
    stationId,
    type,
    now,
    JSON.stringify(event.payload),
  );
  return event;
}

export function listActivities(db: Store, session: Session) {
  requireManager(session);
  return db.all<Activity>(
    'SELECT ' + activityColumns + ' FROM activities WHERE owner_id=? ORDER BY rowid DESC',
    session.actorId,
  );
}

export type ActivityInput = Pick<Activity, 'name' | 'kind' | 'location' | 'startsAt' | 'description'>;
export function createActivity(db: Store, owner: Session, input: ActivityInput, now: number) {
  requireManager(owner);
  const activity: Activity = { id: randomUUID(), ...input };
  db.write(() => {
    db.run(
      'INSERT INTO activities(id,owner_id,name,type,location,starts_at,description) VALUES(?,?,?,?,?,?,?)',
      activity.id,
      owner.actorId,
      input.name,
      input.kind,
      input.location,
      input.startsAt ?? '',
      input.description,
    );
    recordEvent(db, activity.id, null, 'activity.created', '创建活动「' + input.name + '」', now);
  });
  return activity;
}

export function createStation(
  db: Store,
  session: Session,
  activityId: string,
  name: string,
  description: string,
  now: number,
) {
  requireManager(session);
  requireActivity(db, session, activityId);
  return db.write(() => {
    if (
      db.one(
        'SELECT id FROM stations WHERE activity_id=? AND name=? AND removed_at IS NULL',
        activityId,
        name,
      )
    ) {
      throw new DomainError('DUPLICATE_STATION', '本活动已存在同名岗位', 409);
    }
    const station: Station = {
      id: randomUUID(),
      activityId,
      name,
      description,
      readiness: 'NOT_READY',
      note: '',
    };
    db.run(
      'INSERT INTO stations(id,activity_id,name,description,readiness,note) VALUES(?,?,?,?,?,?)',
      station.id,
      activityId,
      name,
      description,
      station.readiness,
      '',
    );
    const event = recordEvent(
      db,
      activityId,
      station.id,
      'station.created',
      '新增岗位「' + name + '」',
      now,
    );
    return { station, event };
  });
}

// 岗位权限之外，定向指令只向发布时固定的收件人开放。非指令事件没有 commandId。
export function commandVisibleToMemberSql(commandId: 'c.id' | 't.command_id' | '?' | "json_extract(payload,'$.commandId')") {
  return `NOT EXISTS (
    SELECT 1 FROM member_addressed_commands direct WHERE direct.command_id=${commandId}
      AND NOT EXISTS (
        SELECT 1 FROM command_member_receipts receipt
        WHERE receipt.command_id=direct.command_id AND receipt.member_id=?
      )
  )`;
}

export function listEvents(
  db: Store,
  activityId: string,
  session: Session,
  beforeSeq?: number,
  limit = 100,
) {
  requireActivity(db, session, activityId);
  const rows = db.all<Omit<BusinessEvent, 'payload'> & { payload: string }>(
    `SELECT event_id AS eventId, activity_id AS activityId,seq,server_time AS serverTime,type,payload
     FROM events WHERE activity_id=? AND (? IS NULL OR station_id=?) AND seq<?
       ${session.role === 'station' ? 'AND ' + commandVisibleToMemberSql("json_extract(payload,'$.commandId')") : ''}
     ORDER BY seq DESC LIMIT ?`,
    activityId,
    session.stationId,
    session.stationId,
    beforeSeq ?? Number.MAX_SAFE_INTEGER,
    ...(session.role === 'station' ? [session.actorId] : []),
    limit,
  );
  return rows.map((row) => ({ ...row, payload: JSON.parse(row.payload) as BusinessEvent['payload'] }));
}

export function snapshot(db: Store, activityId: string, session: Session, online: string[]): Snapshot {
  return db.read(() => {
    requireActivity(db, session, activityId);
    const activity = db.one<Activity>(
      'SELECT ' + activityColumns + ' FROM activities WHERE id=?',
      activityId,
    )!;
    const stations = db.all<Station>(
      'SELECT ' +
        stationColumns +
        ' FROM stations WHERE activity_id=? AND removed_at IS NULL AND (? IS NULL OR id=?) ORDER BY rowid',
      activityId,
      session.stationId,
      session.stationId,
    );
    const receiptOwner = session.role === 'station' ? session.actorId : null;
    const rows = db.all<Omit<Task, 'memberReceipts'> & { memberReceipts: string | null }>(
      `SELECT c.id,t.station_id AS stationId,c.content AS text,c.ack_deadline AS ackDeadline,
       CASE WHEN direct.command_id IS NOT NULL THEN 'members' END AS audience,
       CASE WHEN cancelled.command_id IS NOT NULL THEN 'CANCELLED' ELSE t.status END AS state,
       rev.reason AS cancelReason,newer.content AS replacementText,older.content AS originalText,
       t.issue_note AS issueNote,t.issue_reported_by AS issueReportedBy,t.issue_reported_at AS issueReportedAt,
       c.created_at AS createdAt,
       t.acknowledged_at AS acknowledgedAt,t.completed_at AS completedAt,
       CASE WHEN t.tracks_members=1 THEN (
         SELECT json_group_array(CASE WHEN m.retired_at IS NOT NULL
           THEN json_object('memberId',r.member_id,'acknowledgedAt',r.acknowledged_at,
                            'memberName',m.name,'retired',json('true'))
           WHEN m.replaced_at IS NOT NULL
           THEN json_object('memberId',r.member_id,'acknowledgedAt',r.acknowledged_at,
                            'memberName',m.name,'replaced',json('true'))
           WHEN s.removed_at IS NOT NULL
           THEN json_object('memberId',r.member_id,'acknowledgedAt',r.acknowledged_at,'memberName',m.name)
           ELSE json_object('memberId',r.member_id,'acknowledgedAt',r.acknowledged_at) END)
         FROM command_member_receipts r JOIN station_members m ON m.id=r.member_id
         WHERE r.command_id=c.id AND r.station_id=t.station_id
           AND (? IS NULL OR r.member_id=?)
       ) END AS memberReceipts
       FROM commands c JOIN command_targets t ON c.id=t.command_id JOIN stations s ON s.id=t.station_id
       LEFT JOIN member_addressed_commands direct ON direct.command_id=c.id
       LEFT JOIN cancelled_targets cancelled ON cancelled.command_id=c.id AND cancelled.station_id=t.station_id
       LEFT JOIN command_revisions rev ON rev.command_id=cancelled.command_id
       LEFT JOIN commands newer ON newer.id=rev.replacement_id
       LEFT JOIN command_revisions prev ON prev.replacement_id=c.id
       LEFT JOIN commands older ON older.id=prev.command_id
       WHERE c.activity_id=? AND (? IS NULL OR t.station_id=?)
         ${session.role === 'station' ? 'AND ' + commandVisibleToMemberSql('c.id') : ''}
       ORDER BY c.created_at DESC,c.rowid DESC,t.station_id`,
      receiptOwner,
      receiptOwner,
      activityId,
      session.stationId,
      session.stationId,
      ...(session.role === 'station' ? [session.actorId] : []),
    );
    const tasks = rows.map(({ memberReceipts, audience, ...task }) => ({
      ...task,
      ...(audience && { audience }),
      memberReceipts:
        memberReceipts === null ? null : (JSON.parse(memberReceipts) as Task['memberReceipts']),
    }));
    const throughSeq = db.one<{ seq: number }>('SELECT seq FROM activities WHERE id=?', activityId)!.seq;
    const staff = db
      .all<Omit<StaffMember, 'hasJoined'> & { hasJoined: number }>(
        `SELECT m.id,m.station_id AS stationId,m.name,m.invited_at AS invitedAt,
       m.arrived_at AS arrivedAt,m.has_joined AS hasJoined,i.expires_at AS inviteExpiresAt,
       i.public_version AS inviteVersion
       FROM station_members m JOIN stations s ON s.id=m.station_id
       LEFT JOIN invites i ON i.member_id=m.id
       WHERE s.activity_id=? AND s.removed_at IS NULL AND m.replaced_at IS NULL AND m.retired_at IS NULL
         AND (? IS NULL OR m.station_id=?)
       ORDER BY m.invited_at,m.rowid`,
        activityId,
        session.stationId,
        session.stationId,
      )
      .map((member) => ({ ...member, hasJoined: Boolean(member.hasJoined) }));
    // 人数取自持久化的人员记录；不能用连接数或岗位准备标志推算。
    const attendance = stations.map((station) => {
      const members = staff.filter((member) => member.stationId === station.id);
      return {
        stationId: station.id,
        invitedCount: members.length,
        arrivedCount: members.filter((member) => member.arrivedAt !== null).length,
      };
    });
    return {
      activity,
      stations,
      ...(session.role === 'manager' && {
        archivedStations: db.all<Pick<Station, 'id' | 'name'>>(
          'SELECT id,name FROM stations WHERE activity_id=? AND removed_at IS NOT NULL ORDER BY removed_at,rowid',
          activityId,
        ),
      }),
      tasks,
      events: listEvents(db, activityId, session),
      throughSeq,
      online: online.filter((id) => stations.some((s) => s.id === id)),
      attendance,
      staff,
    };
  });
}

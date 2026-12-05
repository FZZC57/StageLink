import { createHash, randomUUID } from 'node:crypto';
import type { BusinessEvent, Operation, Session, Station, Task } from '@stagelink/contracts';
import { commandVisibleToMemberSql, recordEvent, requireActivity, requireManager, requireStation } from '../modules/activities.js';
import type { Store } from '../persistence/store.js';
import { DomainError, forbidden } from './errors.js';

export interface Outcome {
  ok: boolean;
  code?: string;
  message?: string;
  commandId?: string;
}

function expire(db: Store, activityId: string, commandId: string, stationId: string, now: number) {
  db.run(
    "UPDATE command_targets SET status='EXPIRED' WHERE command_id=? AND station_id=? AND status='PENDING'",
    commandId,
    stationId,
  );
  const task = db.one<{ content: string }>('SELECT content FROM commands WHERE id=?', commandId)!;
  return recordEvent(
    db,
    activityId,
    stationId,
    'command.expired',
    '逾期未确认 · ' + task.content,
    now,
    commandId,
  );
}

export function expirePending(
  db: Store,
  now: number,
  activityId?: string,
  scope: { commandId?: string; stationId?: string } = {},
) {
  return db.write(() => {
    const due = db.all<{ id: string; activityId: string; stationId: string }>(
      `SELECT c.id,c.activity_id AS activityId,t.station_id AS stationId FROM command_targets t
       JOIN commands c ON c.id=t.command_id JOIN stations s ON s.id=t.station_id
       WHERE s.removed_at IS NULL AND t.status='PENDING' AND c.ack_deadline<=?
       AND NOT EXISTS (
         SELECT 1 FROM cancelled_targets WHERE command_id=c.id AND station_id=t.station_id
       )
       AND (? IS NULL OR c.activity_id=?) AND (? IS NULL OR c.id=?) AND (? IS NULL OR t.station_id=?)`,
      now,
      activityId ?? null,
      activityId ?? null,
      scope.commandId ?? null,
      scope.commandId ?? null,
      scope.stationId ?? null,
      scope.stationId ?? null,
    );
    return due.map((row) => expire(db, row.activityId, row.id, row.stationId, now));
  });
}

type PublishPayload = Extract<Operation, { type: 'publish' }>['payload'];

function publishStations(db: Store, activityId: string, payload: PublishPayload) {
  if (!('memberIds' in payload)) {
    const ids = 'stationIds' in payload ? [...payload.stationIds].sort() : [payload.stationId];
    return ids.map((id) => requireStation(db, activityId, id));
  }
  const members = db.all<{ id: string; name: string }>(
    `SELECT s.id,s.name FROM station_members m JOIN stations s ON m.station_id=s.id
     WHERE s.activity_id=? AND s.removed_at IS NULL AND m.has_joined=1
       AND m.replaced_at IS NULL AND m.retired_at IS NULL
       AND m.id IN (SELECT value FROM json_each(?)) ORDER BY s.id`,
    activityId, JSON.stringify(payload.memberIds),
  );
  if (!members.length || members.length !== payload.memberIds.length) {
    throw new DomainError('INVALID_RECIPIENTS', '部分收件人已不在当前活动的已加入名单中，请重新选择。', 409);
  }
  return [...new Map(members.map((station) => [station.id, station])).values()];
}

function publish(
  db: Store,
  op: Extract<Operation, { type: 'publish' }>,
  now: number,
  events: BusinessEvent[],
): Outcome {
  const { text, ackDeadline } = op.payload;
  // 所有岗位先核验，再写入：业务拒绝会保存为请求结果，不能留下部分分发。
  const stations = publishStations(db, op.activityId, op.payload);
  if (ackDeadline != null && ackDeadline <= now)
    throw new DomainError('DEADLINE_PASSED', '接单截止时间已到，请选择晚于服务器当前时间的时刻。');
  const id = randomUUID();
  db.run('INSERT INTO commands VALUES(?,?,?,?,?)', id, op.activityId, text, ackDeadline ?? null, now);
  const recipients = 'memberIds' in op.payload ? JSON.stringify(op.payload.memberIds) : null;
  if (recipients !== null) db.run('INSERT INTO member_addressed_commands(command_id) VALUES(?)', id);
  for (const station of stations) {
    db.run(
      "INSERT INTO command_targets(activity_id,command_id,station_id,status,tracks_members) VALUES(?,?,?,'PENDING',1)",
      op.activityId,
      id,
      station.id,
    );
    db.run(
      `INSERT INTO command_member_receipts(command_id,station_id,member_id)
       SELECT ?,station_id,id FROM station_members WHERE station_id=? AND replaced_at IS NULL AND retired_at IS NULL
         AND (? IS NULL OR id IN (SELECT value FROM json_each(?)))`,
      id,
      station.id,
      recipients,
      recipients,
    );
    events.push(
      recordEvent(
        db,
        op.activityId,
        station.id,
        'command.published',
        station.name + ' · ' + text,
        now,
        id,
      ),
    );
  }
  return { ok: true, commandId: id };
}

function reportReadiness(
  db: Store,
  op: Extract<Operation, { type: 'ready' }>,
  station: Station,
  memberId: string,
  now: number,
  events: BusinessEvent[],
): Outcome {
  const { readiness } = op.payload;
  const note = readiness === 'ISSUE' ? (op.payload.note ?? '') : '';
  if (station.readiness !== readiness || station.note !== note) {
    const reporter = readiness === 'ISSUE' ? memberName(db, station.id, memberId) : null;
    db.run(
      'UPDATE stations SET readiness=?,note=?,issue_reported_by=?,issue_reported_at=? WHERE id=?',
      readiness, note, reporter, readiness === 'ISSUE' ? now : null, station.id,
    );
    const stateLabel = { NOT_READY: '未准备', READY: '已准备', ISSUE: '有问题' }[readiness];
    events.push(
      recordEvent(
        db,
        op.activityId,
        station.id,
        'station.readiness',
        station.name + (reporter ? '（' + reporter + '）' : '') + ' · ' + stateLabel + (note ? ' · ' + note : ''),
        now,
      ),
    );
  }
  return { ok: true };
}

function memberName(db: Store, stationId: string, memberId: string) {
  return db.one<{ name: string }>(
    'SELECT name FROM station_members WHERE id=? AND station_id=?',
    memberId, stationId,
  )?.name ?? null;
}

function recordReceipt(
  db: Store,
  op: Extract<Operation, { type: 'ack' | 'complete' | 'reportIssue' | 'resume' }>,
  station: Station,
  memberId: string,
  now: number,
  events: BusinessEvent[],
): Outcome {
  const commandId = op.payload.commandId;
  const target = db.one<
    Pick<Task, 'state' | 'issueNote' | 'ackDeadline' | 'text' | 'acknowledgedAt' | 'completedAt'>
  >(
    `SELECT CASE WHEN cancelled.command_id IS NULL THEN t.status ELSE 'CANCELLED' END AS state,
     t.issue_note AS issueNote,t.acknowledged_at AS acknowledgedAt,
     t.completed_at AS completedAt,c.ack_deadline AS ackDeadline,c.content AS text
     FROM command_targets t JOIN commands c ON c.id=t.command_id
     LEFT JOIN cancelled_targets cancelled ON cancelled.command_id=t.command_id AND cancelled.station_id=t.station_id
     WHERE t.activity_id=? AND t.command_id=? AND t.station_id=? AND ${commandVisibleToMemberSql('t.command_id')}`,
    op.activityId,
    commandId,
    station.id,
    memberId,
  );
  if (!target) throw forbidden();
  if (target.state === 'CANCELLED')
    return { ok: false, code: 'CANCELLED', message: '原指令已取消' };
  if (target.state === 'PENDING' && target.ackDeadline !== null && now >= target.ackDeadline) {
    events.push(expire(db, op.activityId, commandId, station.id, now));
    target.state = 'EXPIRED';
  }
  // A late first receipt must commit the expiry event together with its negative result.
  if (target.state === 'EXPIRED') return { ok: false, code: 'EXPIRED', message: '指令已过接单截止时间' };
  let eventType: string;
  let summary: string;
  const previousState = target.state;
  switch (op.type) {
    case 'ack': {
      const personal = db.run(
        `UPDATE command_member_receipts SET acknowledged_at=?
         WHERE command_id=? AND station_id=? AND member_id=? AND acknowledged_at IS NULL`,
        now,
        commandId,
        station.id,
        memberId,
      );
      if (target.state !== 'PENDING') {
        if (!personal.changes) return { ok: true, commandId };
        eventType = 'command.memberAcknowledged';
        summary = '个人确认收到 · ' + target.text;
        break;
      }
      target.state = 'ACKNOWLEDGED';
      target.acknowledgedAt = now;
      eventType = 'command.acknowledged';
      summary = '确认收到 · ' + target.text;
      break;
    }
    case 'reportIssue':
      if (target.state === 'BLOCKED' && target.issueNote === op.payload.note)
        return { ok: true, commandId };
      if (target.state !== 'ACKNOWLEDGED')
        throw new DomainError('INVALID_STATE', '只有已确认且正在执行的指令可以上报困难', 409);
      target.state = 'BLOCKED';
      target.issueNote = op.payload.note;
      eventType = 'command.issueReported';
      summary = '执行受阻 · ' + target.text + ' · ' + target.issueNote;
      break;
    case 'resume':
      if (target.state !== 'BLOCKED')
        throw new DomainError('INVALID_STATE', '只有执行受阻的指令可以恢复', 409);
      target.state = 'ACKNOWLEDGED';
      target.issueNote = '';
      eventType = 'command.resumed';
      summary = '恢复执行 · ' + target.text;
      break;
    case 'complete':
      if (target.state === 'COMPLETED') return { ok: true, commandId };
      if (target.state === 'PENDING')
        throw new DomainError('INVALID_STATE', '请先人工确认收到指令', 409);
      if (target.state === 'BLOCKED')
        throw new DomainError('INVALID_STATE', '请先解决困难并恢复执行', 409);
      target.state = 'COMPLETED';
      target.completedAt = now;
      eventType = 'command.completed';
      summary = '报告完成 · ' + target.text;
      break;
  }
  const name = memberName(db, station.id, memberId);
  if (target.state !== previousState) {
    db.run(
      `UPDATE command_targets SET status=?,issue_note=?,issue_reported_by=?,issue_reported_at=?,
       acknowledged_at=?,completed_at=? WHERE command_id=? AND station_id=?`,
      target.state,
      target.issueNote,
      target.state === 'BLOCKED' ? name : null,
      target.state === 'BLOCKED' ? now : null,
      target.acknowledgedAt,
      target.completedAt,
      commandId,
      station.id,
    );
  }
  const actor = name ? `${station.name}（${name}）` : station.name;
  events.push(
    recordEvent(db, op.activityId, station.id, eventType, actor + ' ' + summary, now, commandId),
  );
  return { ok: true, commandId };
}

function change(
  db: Store,
  op: Operation,
  session: Session,
  now: number,
  events: BusinessEvent[],
): Outcome {
  if (op.type === 'revise') {
    requireManager(session);
    const { commandId, reason, replacement } = op.payload;
    // 截止瞬间按服务器时间结算，避免定时扫描前给逾期岗位再次发令。
    events.push(...expirePending(db, now, op.activityId, { commandId }));
    const targets = db.all<{ id: string; text: string }>(
      `SELECT t.station_id AS id,c.content AS text
      FROM command_targets t JOIN commands c ON c.id=t.command_id JOIN stations s ON s.id=t.station_id
      WHERE t.command_id=? AND c.activity_id=? AND s.removed_at IS NULL
      AND t.status IN ('PENDING','ACKNOWLEDGED','BLOCKED')
      AND NOT EXISTS (SELECT 1 FROM command_revisions WHERE command_id=c.id)`,
      commandId,
      op.activityId,
    );
    if (!targets.length) throw new DomainError('INVALID_STATE', '没有可取消的执行中岗位', 409);
    const activeStations = targets.map((target) => target.id);
    let recipients: { stationIds: string[] } | { memberIds: string[] } = { stationIds: activeStations };
    if (replacement && db.one('SELECT 1 FROM member_addressed_commands WHERE command_id=?', commandId)) {
      const remaining = db.all<{ id: string }>(
        `SELECT m.id FROM command_member_receipts r JOIN station_members m ON m.id=r.member_id
         WHERE r.command_id=? AND r.station_id IN (SELECT value FROM json_each(?))
           AND m.replaced_at IS NULL AND m.retired_at IS NULL`,
        commandId, JSON.stringify(activeStations),
      );
      if (!remaining.length)
        throw new DomainError('INVALID_RECIPIENTS', '原指令的指定人员均已离岗，可取消原指令后重新选人发布。', 409);
      recipients = { memberIds: remaining.map((row) => row.id) };
    }
    const next = replacement
      ? publish(
          db,
          {
            ...op,
            type: 'publish',
            payload: {
              ...recipients,
              text: replacement,
            },
          },
          now,
          events,
        ).commandId
      : null;
    db.run('INSERT INTO command_revisions VALUES(?,?,?)', commandId, reason, next ?? null);
    for (const target of targets)
      db.run('INSERT INTO cancelled_targets VALUES(?,?)', commandId, target.id);
    for (const target of targets)
      events.push(
        recordEvent(
          db,
          op.activityId,
          target.id,
          'command.cancelled',
          '取消「' + target.text + '」 · ' + reason + (replacement ? ' · 新指令：' + replacement : ''),
          now,
          commandId,
        ),
      );
    return { ok: true, commandId: next ?? commandId };
  }
  if (op.type === 'publish') {
    requireManager(session);
    return publish(db, op, now, events);
  }
  if (session.role !== 'station' || !session.stationId) throw forbidden();
  const station = requireStation(db, op.activityId, session.stationId);
  if (op.type === 'arrive' || (op.type === 'ready' && op.payload.readiness === 'READY')) {
    const member = db.one<{ name: string; arrivedAt: number | null }>(
      'SELECT name,arrived_at AS arrivedAt FROM station_members WHERE id=? AND station_id=?',
      session.actorId,
      station.id,
    );
    if (!member) throw forbidden();
    if (member.arrivedAt === null) {
      db.run(
        'UPDATE station_members SET arrived_at=? WHERE id=? AND arrived_at IS NULL',
        now,
        session.actorId,
      );
      events.push(
        recordEvent(
          db,
          op.activityId,
          station.id,
          'staff.arrived',
          member.name + ' 确认到岗 · ' + station.name,
          now,
        ),
      );
    }
    if (op.type === 'arrive') return { ok: true };
  }
  return op.type === 'ready'
    ? reportReadiness(db, op, station, session.actorId, now, events)
    : recordReceipt(db, op, station, session.actorId, now, events);
}

function operationKey(activityId: string, session: Session, requestId: string) {
  return [activityId, session.role + '/' + session.actorId, requestId];
}

function fingerprint(type: Operation['type'], payload: Operation['payload']) {
  return createHash('sha256')
    .update(JSON.stringify([type, Object.entries(payload).sort(([a], [b]) => a.localeCompare(b))]))
    .digest('hex');
}

function requestFingerprints(op: Operation) {
  if (op.type !== 'publish') return [fingerprint(op.type, op.payload)];
  if ('memberIds' in op.payload) {
    return [fingerprint(op.type, {
      memberIds: [...op.payload.memberIds].sort(),
      text: op.payload.text,
      ackDeadline: op.payload.ackDeadline ?? null,
    })];
  }
  const stationIds = ('stationIds' in op.payload ? [...op.payload.stationIds] : [op.payload.stationId]).sort();
  const payload = {
    ...(stationIds.length === 1 ? { stationId: stationIds[0] } : { stationIds }),
    text: op.payload.text,
  };
  const ackDeadline = op.payload.ackDeadline ?? null;
  const current = fingerprint(op.type, { ...payload, ackDeadline });
  // v0.1 会区分缺省期限与 null。读取旧库时接受两种旧表示，保留原请求的重试能力。
  if (ackDeadline === null) return [current, fingerprint(op.type, payload)];
  return [current];
}

export function lookupOutcome(db: Store, activityId: string, session: Session, requestId: string) {
  requireActivity(db, session, activityId);
  const row = db.one<{ result: string }>(
    'SELECT result FROM requests WHERE activity_id=? AND actor=? AND request_id=?',
    ...operationKey(activityId, session, requestId),
  );
  if (!row) throw new DomainError('REQUEST_NOT_FOUND', '未查到这次操作的结果', 404);
  return { type: 'result' as const, requestId, ...(JSON.parse(row.result) as Outcome) };
}

export function applyOperation(db: Store, op: Operation, session: Session, clock: () => number) {
  return db.write(() => {
    requireActivity(db, session, op.activityId);
    const now = clock();
    const params = operationKey(op.activityId, session, op.requestId);
    const fingerprints = requestFingerprints(op);
    const previous = db.one<{ fingerprint: string; result: string }>(
      'SELECT fingerprint,result FROM requests WHERE activity_id=? AND actor=? AND request_id=?',
      ...params,
    );
    const events: BusinessEvent[] = [];
    if (previous) {
      if (!fingerprints.includes(previous.fingerprint))
        throw new DomainError('IDEMPOTENCY_CONFLICT', '请求编号已用于其他内容', 409);
      return { result: JSON.parse(previous.result) as Outcome, events };
    }
    let result: Outcome;
    try {
      result = change(db, op, session, now, events);
    } catch (error) {
      if (!(error instanceof DomainError)) throw error;
      result = { ok: false, code: error.code, message: error.message };
    }
    db.run('INSERT INTO requests VALUES(?,?,?,?,?)', ...params, fingerprints[0], JSON.stringify(result));
    return { result, events };
  });
}

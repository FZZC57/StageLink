import { randomBytes, randomUUID } from 'node:crypto';
import { MAX_STAFF_INVITATIONS } from '@stagelink/contracts';
import { DomainError, forbidden } from '../domain/errors.js';
import type { Store } from '../persistence/store.js';
import { recordEvent, requireStation } from './activities.js';
import { digest } from './auth.js';

function invitation(db: Store, stationId: string, memberId: string, name: string, expiresAt: number) {
  const token = randomBytes(32).toString('base64url');
  const inviteVersion = randomUUID();
  db.run(
    `INSERT INTO invites(token_hash,station_id,member_id,expires_at,public_version) VALUES(?,?,?,?,?)
     ON CONFLICT(member_id) DO UPDATE SET token_hash=excluded.token_hash,expires_at=excluded.expires_at,
       public_version=excluded.public_version`,
    digest(token),
    stationId,
    memberId,
    expiresAt,
    inviteVersion,
  );
  return { memberId, name, token, expiresAt, inviteVersion };
}

function inviteNewMembers(db: Store, stationId: string, count: number, now: number, expiresAt: number) {
  const members = db.all<{ name: string }>(
    'SELECT name FROM station_members WHERE station_id=? AND replaced_at IS NULL',
    stationId,
  );
  const names = new Set(members.map((member) => member.name));
  let nextNumber = members.length + 1;
  return Array.from({ length: count }, () => {
    const memberId = randomUUID();
    while (names.has('待加入人员 ' + nextNumber)) nextNumber++;
    const name = '待加入人员 ' + nextNumber;
    nextNumber++;
    db.run(
      'INSERT INTO station_members(id,station_id,name,invited_at,arrived_at) VALUES(?,?,?,?,NULL)',
      memberId,
      stationId,
      name,
      now,
    );
    return invitation(db, stationId, memberId, name, expiresAt);
  });
}

export function createInvitations(
  db: Store,
  activityId: string,
  stationId: string,
  count: number,
  now: number,
  expiresAt: number,
) {
  return db.write(() => {
    const station = requireStation(db, activityId, stationId);
    if (!Number.isInteger(count) || count < 1 || count > MAX_STAFF_INVITATIONS)
      throw new DomainError('INVALID_INPUT', '每次可创建 1–' + MAX_STAFF_INVITATIONS + ' 份人员邀请');
    const invitations = inviteNewMembers(db, stationId, count, now, expiresAt);
    const event = recordEvent(
      db,
      activityId,
      stationId,
      'staff.invited',
      station.name + ' 新增 ' + count + ' 份人员邀请',
      now,
    );
    return { invitations, events: [event] };
  });
}

export function renewInvitation(
  db: Store,
  activityId: string,
  stationId: string,
  memberId: string,
  now: number,
  expiresAt: number,
) {
  return db.write(() => {
    const station = requireStation(db, activityId, stationId);
    const member = db.one<{ name: string }>(
      'SELECT name FROM station_members WHERE id=? AND station_id=? AND replaced_at IS NULL',
      memberId,
      stationId,
    );
    if (!member) throw forbidden();
    const renewed = invitation(db, stationId, memberId, member.name, expiresAt);
    const event = recordEvent(
      db,
      activityId,
      stationId,
      'staff.invitation_renewed',
      station.name + ' 补发 ' + member.name + ' 的加入邀请',
      now,
    );
    return { invitation: renewed, events: [event] };
  });
}

export function withdrawInvitation(
  db: Store,
  activityId: string,
  stationId: string,
  memberId: string,
  now: number,
) {
  return db.write(() => {
    const station = requireStation(db, activityId, stationId);
    const member = db.one<{ name: string; has_joined: number; arrived_at: number | null }>(
      'SELECT name,has_joined,arrived_at FROM station_members WHERE id=? AND station_id=? AND replaced_at IS NULL',
      memberId,
      stationId,
    );
    if (!member) return { events: [] };
    if (member.has_joined || member.arrived_at !== null)
      throw new DomainError('MEMBER_JOINED', '这位工作人员已加入岗位，只能撤回尚未使用的名额。', 409);
    db.run('DELETE FROM invites WHERE member_id=?', memberId);
    db.run('DELETE FROM station_members WHERE id=?', memberId);
    const event = recordEvent(
      db,
      activityId,
      stationId,
      'staff.invitation_withdrawn',
      station.name + ' 撤回「' + member.name + '」的名额',
      now,
    );
    return { events: [event] };
  });
}

export function replaceMember(
  db: Store,
  activityId: string,
  stationId: string,
  memberId: string,
  now: number,
  expiresAt: number,
) {
  return db.write(() => {
    const station = requireStation(db, activityId, stationId);
    const member = db.one<{ name: string; has_joined: number; replaced_at: number | null }>(
      'SELECT name,has_joined,replaced_at FROM station_members WHERE id=? AND station_id=?',
      memberId,
      stationId,
    );
    if (!member) throw forbidden();
    if (member.replaced_at !== null)
      throw new DomainError('MEMBER_REPLACED', '此成员已被更换，请查看当前名册。', 409);
    if (!member.has_joined)
      throw new DomainError('MEMBER_NOT_JOINED', '此名额尚未加入，可直接使用或补发邀请。', 409);

    // 保留原成员用于查询历史到岗与回执；接替者使用独立的成员身份。
    db.run('UPDATE station_members SET replaced_at=? WHERE id=?', now, memberId);
    db.run('DELETE FROM invites WHERE member_id=?', memberId);
    db.run('DELETE FROM sessions WHERE member_id=?', memberId);
    const [next] = inviteNewMembers(db, stationId, 1, now, expiresAt);
    const event = recordEvent(
      db,
      activityId,
      stationId,
      'staff.replaced',
      station.name + ' 更换成员「' + member.name + '」，已为接替者生成邀请',
      now,
    );
    return { invitation: next, events: [event] };
  });
}

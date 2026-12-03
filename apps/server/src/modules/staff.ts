import { randomBytes, randomUUID } from 'node:crypto';
import { MAX_STAFF_INVITATIONS } from '@stagelink/contracts';
import { DomainError, forbidden } from '../domain/errors.js';
import type { Store } from '../persistence/store.js';
import { recordEvent, requireStation } from './activities.js';
import { digest } from './auth.js';

function invitation(db: Store, stationId: string, memberId: string, name: string, expiresAt: number) {
  const token = randomBytes(32).toString('base64url');
  db.run(
    `INSERT INTO invites(token_hash,station_id,member_id,expires_at) VALUES(?,?,?,?)
     ON CONFLICT(member_id) DO UPDATE SET token_hash=excluded.token_hash,expires_at=excluded.expires_at`,
    digest(token),
    stationId,
    memberId,
    expiresAt,
  );
  return { memberId, name, token, expiresAt };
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
    const previous = db.one<{ n: number }>(
      'SELECT count(*) AS n FROM station_members WHERE station_id=?',
      stationId,
    )!.n;
    const invitations = Array.from({ length: count }, (_, index) => {
      const memberId = randomUUID();
      const name = '待加入人员 ' + (previous + index + 1);
      db.run(
        'INSERT INTO station_members(id,station_id,name,invited_at,arrived_at) VALUES(?,?,?,?,NULL)',
        memberId,
        stationId,
        name,
        now,
      );
      return invitation(db, stationId, memberId, name, expiresAt);
    });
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
      'SELECT name FROM station_members WHERE id=? AND station_id=?',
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

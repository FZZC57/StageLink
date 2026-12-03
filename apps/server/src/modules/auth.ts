import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { Session } from '@stagelink/contracts';
import type { Store } from '../persistence/store.js';
import { DomainError, unauthorized } from '../domain/errors.js';
import { recordEvent } from './activities.js';

const deriveKey = promisify(scrypt);
const token = () => randomBytes(32).toString('base64url');
export const digest = (value: string) => createHash('sha256').update(value).digest('hex');

export async function initializeOwner(db: Store, username: string, password: string) {
  if (!username.trim() || username.length > 80 || password.length < 10 || password.length > 200) {
    throw new Error('用户名应为 1–80 字符，密码应为 10–200 字符');
  }
  if (db.one('SELECT id FROM users LIMIT 1')) throw new Error('已初始化负责人，原账户已保留');
  const salt = randomBytes(16).toString('hex');
  const key = (await deriveKey(password, salt, 64)) as Buffer;
  db.write(() => {
    if (db.one('SELECT id FROM users LIMIT 1')) throw new Error('已初始化负责人');
    db.run(
      'INSERT INTO users VALUES(?,?,?)',
      randomUUID(),
      username.trim(),
      salt + ':' + key.toString('hex'),
    );
  });
}

export async function login(db: Store, username: string, password: string, now: number, ttl: number) {
  const user = db.one<{ id: string; password_hash: string }>(
    'SELECT id,password_hash FROM users WHERE username=?',
    username,
  );
  const [salt, hash] = (user?.password_hash ?? 'no-user:' + '0'.repeat(128)).split(':');
  const key = (await deriveKey(password, salt, 64)) as Buffer;
  if (!timingSafeEqual(Buffer.from(hash, 'hex'), key) || !user)
    throw new DomainError('BAD_LOGIN', '用户名或密码有误', 401);
  const secret = token();
  db.run(
    'INSERT INTO sessions(token_hash,user_id,station_id,member_id,expires_at) VALUES(?,?,NULL,NULL,?)',
    digest(secret),
    user.id,
    now + ttl,
  );
  return secret;
}

export function join(db: Store, invitation: string, now: number, ttl: number, name?: string) {
  return db.write(() => {
    const invite = db.one<{ stationId: string; memberId: string; activityId: string; name: string }>(
      `SELECT i.station_id AS stationId,i.member_id AS memberId,s.activity_id AS activityId,m.name
       FROM invites i JOIN station_members m ON m.id=i.member_id AND m.station_id=i.station_id
       JOIN stations s ON s.id=i.station_id WHERE i.token_hash=? AND i.expires_at>?`,
      digest(invitation),
      now,
    );
    if (!invite)
      throw new DomainError('INVALID_INVITE', '链接已失效或已使用，请向负责人获取新链接', 403);
    const memberName = name?.trim() || invite.name;
    if (memberName.length > 80) throw new DomainError('INVALID_INPUT', '姓名不能超过 80 个字符');
    const secret = token();
    db.run('DELETE FROM invites WHERE member_id=?', invite.memberId);
    db.run('DELETE FROM sessions WHERE member_id=?', invite.memberId);
    db.run(
      'UPDATE station_members SET name=? WHERE id=? AND station_id=?',
      memberName,
      invite.memberId,
      invite.stationId,
    );
    db.run(
      'INSERT INTO sessions(token_hash,user_id,station_id,member_id,expires_at) VALUES(?,NULL,?,?,?)',
      digest(secret),
      invite.stationId,
      invite.memberId,
      now + ttl,
    );
    const event = recordEvent(
      db,
      invite.activityId,
      invite.stationId,
      'staff.joined',
      memberName + ' 已加入岗位，待本人确认到岗',
      now,
    );
    return { secret, event };
  });
}

export function resolveSession(db: Store, tokenHash: string, now: number): Session {
  const row = db.one<{
    user_id: string | null;
    station_id: string | null;
    member_id: string | null;
    activity_id: string | null;
  }>(
    `SELECT s.user_id,s.station_id,s.member_id,p.activity_id FROM sessions s LEFT JOIN stations p ON s.station_id=p.id
     WHERE s.token_hash=? AND s.expires_at>?`,
    tokenHash,
    now,
  );
  if (!row) throw unauthorized();
  if (row.user_id) return { role: 'manager', actorId: row.user_id, activityId: null, stationId: null };
  return {
    role: 'station',
    actorId: row.member_id!,
    activityId: row.activity_id,
    stationId: row.station_id,
  };
}

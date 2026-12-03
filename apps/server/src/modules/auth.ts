import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { registerSchema, type Session } from '@stagelink/contracts';
import type { Store } from '../persistence/store.js';
import { DomainError, unauthorized } from '../domain/errors.js';

const deriveKey = promisify(scrypt);
const token = () => randomBytes(32).toString('base64url');
export const digest = (value: string) => createHash('sha256').update(value).digest('hex');

async function prepareAccount(input: unknown) {
  const parsed = registerSchema.safeParse(input);
  if (!parsed.success)
    throw new DomainError('INVALID_INPUT', '用户名应为 1–80 字符，密码应为 10–200 字符');
  const { username, password } = parsed.data;
  const salt = randomBytes(16).toString('hex');
  const key = (await deriveKey(password, salt, 64)) as Buffer;
  return { username, passwordHash: salt + ':' + key.toString('hex') };
}

function insertManager(db: Store, account: { username: string; passwordHash: string }) {
  const id = randomUUID();
  const { changes } = db.run(
    'INSERT INTO users(id,username,password_hash) VALUES(?,?,?) ON CONFLICT(username) DO NOTHING',
    id,
    account.username,
    account.passwordHash,
  );
  if (!changes) throw new DomainError('USERNAME_TAKEN', '这个用户名已被使用，请换一个', 409);
  return id;
}

export async function initializeOwner(db: Store, username: string, password: string) {
  const account = await prepareAccount({ username, password });
  db.write(() => {
    if (db.one('SELECT id FROM users LIMIT 1')) throw new Error('已初始化负责人，原账户已保留');
    insertManager(db, account);
  });
}

export function revokeSessions(db: Store, hashes: string[]) {
  for (const hash of hashes) db.run('DELETE FROM sessions WHERE token_hash=?', hash);
}

function issueManagerSession(db: Store, userId: string, expiresAt: number, previous: string[]) {
  const secret = token();
  revokeSessions(db, previous);
  db.run('INSERT INTO sessions VALUES(?,?,NULL,?)', digest(secret), userId, expiresAt);
  return secret;
}

export async function registerManager(
  db: Store,
  input: unknown,
  now: number,
  ttl: number,
  previous: string[],
) {
  const account = await prepareAccount(input);
  return db.write(() => {
    const id = insertManager(db, account);
    return issueManagerSession(db, id, now + ttl, previous);
  });
}

export async function login(
  db: Store,
  username: string,
  password: string,
  now: number,
  ttl: number,
  previous: string[],
) {
  const user = db.one<{ id: string; password_hash: string }>(
    'SELECT id,password_hash FROM users WHERE username=?',
    username,
  );
  const [salt, hash] = (user?.password_hash ?? 'no-user:' + '0'.repeat(128)).split(':');
  const key = (await deriveKey(password, salt, 64)) as Buffer;
  if (!timingSafeEqual(Buffer.from(hash, 'hex'), key) || !user)
    throw new DomainError('BAD_LOGIN', '用户名或密码有误', 401);
  return db.write(() => issueManagerSession(db, user.id, now + ttl, previous));
}

export function newInvite(db: Store, stationId: string, expiresAt: number) {
  const secret = token();
  db.run('INSERT OR REPLACE INTO invites VALUES(?,?,?)', digest(secret), stationId, expiresAt);
  return secret;
}

export function join(db: Store, invitation: string, now: number, ttl: number, previous: string[]) {
  return db.write(() => {
    const invite = db.one<{ station_id: string }>(
      'SELECT station_id FROM invites WHERE token_hash=? AND expires_at>?',
      digest(invitation),
      now,
    );
    if (!invite)
      throw new DomainError('INVALID_INVITE', '链接已失效或已使用，请向负责人获取新链接', 403);
    const secret = token();
    db.run('DELETE FROM invites WHERE station_id=?', invite.station_id);
    revokeSessions(db, previous);
    db.run('DELETE FROM sessions WHERE station_id=?', invite.station_id);
    db.run('INSERT INTO sessions VALUES(?,NULL,?,?)', digest(secret), invite.station_id, now + ttl);
    return secret;
  });
}

export function findSession(db: Store, tokenHash: string, now: number): Session | null {
  const row = db.one<{
    user_id: string | null;
    username: string | null;
    station_id: string | null;
    activity_id: string | null;
  }>(
    `SELECT s.user_id,u.username,s.station_id,p.activity_id FROM sessions s
     LEFT JOIN users u ON s.user_id=u.id LEFT JOIN stations p ON s.station_id=p.id
     WHERE s.token_hash=? AND s.expires_at>?`,
    tokenHash,
    now,
  );
  if (!row) return null;
  if (row.user_id)
    return {
      role: 'manager',
      actorId: row.user_id,
      username: row.username!,
      activityId: null,
      stationId: null,
    };
  return {
    role: 'station',
    actorId: row.station_id!,
    activityId: row.activity_id,
    stationId: row.station_id,
  };
}

export function resolveSession(db: Store, tokenHash: string, now: number): Session {
  const session = findSession(db, tokenHash, now);
  if (!session) throw unauthorized();
  return session;
}

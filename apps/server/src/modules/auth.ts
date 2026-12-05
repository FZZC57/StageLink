import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { registerSchema, REGISTRATION_CODE_REQUIRED, type InvitationPreview, type Session } from '@stagelink/contracts';
import type { Store } from '../persistence/store.js';
import { DomainError, unauthorized } from '../domain/errors.js';
import { recordEvent } from './activities.js';

const deriveKey = promisify(scrypt);
const token = () => randomBytes(32).toString('base64url');
const sha256 = (value: string) => createHash('sha256').update(value).digest();
export const digest = (value: string) => sha256(value).toString('hex');
export const invalidInvitation = () =>
  new DomainError('INVALID_INVITE', '链接已失效或已使用，请向负责人获取新链接', 403);

async function prepareAccount(input: unknown, requiredCode?: string) {
  const parsed = registerSchema.safeParse(input);
  if (!parsed.success)
    throw new DomainError('INVALID_INPUT', '用户名应为 1–80 字符，密码应为 10–200 字符');
  const { username, password, registrationCode } = parsed.data;
  if (requiredCode && !timingSafeEqual(sha256(registrationCode ?? ''), sha256(requiredCode))) {
    throw new DomainError(
      REGISTRATION_CODE_REQUIRED,
      registrationCode ? '负责人注册码有误，请核对后重试。' : '此站点需要负责人注册码，请向部署者索取。',
      403,
    );
  }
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
  db.run(
    'INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)',
    digest(secret),
    userId,
    expiresAt,
  );
  return secret;
}

export async function registerManager(
  db: Store,
  input: unknown,
  now: number,
  ttl: number,
  previous: string[],
  requiredCode?: string,
) {
  const account = await prepareAccount(input, requiredCode);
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

function availableInvitation(db: Store, tokenHash: string, now: number) {
  return db.one<{
    stationId: string; stationName: string; activityId: string; activityName: string;
    memberId: string; name: string; hasJoined: number;
  }>(
    `SELECT s.id AS stationId,s.name AS stationName,a.id AS activityId,a.name AS activityName,
            m.id AS memberId,m.name,m.has_joined AS hasJoined
     FROM invites i JOIN station_members m ON m.id=i.member_id AND m.station_id=i.station_id
     JOIN stations s ON s.id=i.station_id JOIN activities a ON a.id=s.activity_id
     WHERE i.token_hash=? AND i.expires_at>? AND m.replaced_at IS NULL AND m.retired_at IS NULL AND s.removed_at IS NULL`,
    tokenHash, now,
  );
}

export function previewInvitation(
  db: Store, token: string, now: number, sessionHash: string | null,
): InvitationPreview {
  return db.read(() => {
    const tokenHash = digest(token);
    const identity = sessionHash && db.one<{
      actorId: string; memberName: string; stationName: string; joinHash: string | null;
    }>(
      `SELECT m.id AS actorId,m.name AS memberName,s.name AS stationName,c.join_invite_hash AS joinHash
       FROM sessions c JOIN station_members m ON m.id=c.member_id JOIN stations s ON s.id=m.station_id
       WHERE c.token_hash=? AND c.expires_at>?`, sessionHash, now,
    );
    const current = identity
      ? { actorId: identity.actorId, memberName: identity.memberName, stationName: identity.stationName }
      : null;
    if (identity && identity.joinHash === tokenHash) return { current, invitation: { state: 'current' } };
    const invite = availableInvitation(db, tokenHash, now);
    if (!invite) return { current, invitation: { state: 'unavailable' } };
    if (invite.memberId === current?.actorId) return { current, invitation: { state: 'current' } };
    return {
      current,
      invitation: {
        state: 'available', activityName: invite.activityName, stationName: invite.stationName,
        purpose: invite.hasJoined ? 'recover' : 'join',
      },
    };
  });
}

export function join(
  db: Store,
  invitation: string,
  now: number,
  ttl: number,
  name?: string,
  previous: string[] = [],
) {
  return db.write(() => {
    const tokenHash = digest(invitation);
    const invite = availableInvitation(db, tokenHash, now);
    if (!invite) throw invalidInvitation();
    const memberName = name?.trim() || invite.name;
    if (memberName.length > 80) throw new DomainError('INVALID_INPUT', '姓名不能超过 80 个字符');
    if (invite.hasJoined && memberName !== invite.name)
      throw new DomainError(
        'MEMBER_NAME_MISMATCH',
        '此链接用于原成员恢复岗位，请填写首次加入时的称呼。接替岗位请向负责人索取换人邀请。',
        409,
      );
    const secret = token();
    db.run('DELETE FROM invites WHERE member_id=?', invite.memberId);
    revokeSessions(db, previous);
    db.run('DELETE FROM sessions WHERE member_id=?', invite.memberId);
    db.run(
      'UPDATE station_members SET name=?,has_joined=1 WHERE id=? AND station_id=?',
      memberName,
      invite.memberId,
      invite.stationId,
    );
    db.run(
      'INSERT INTO sessions(token_hash,user_id,station_id,member_id,expires_at,join_invite_hash) VALUES(?,NULL,?,?,?,?)',
      digest(secret),
      invite.stationId,
      invite.memberId,
      now + ttl,
      tokenHash,
    );
    const event = recordEvent(
      db,
      invite.activityId,
      invite.stationId,
      'staff.joined',
      memberName + ' 已加入岗位',
      now,
    );
    return { secret, event };
  });
}

export function findSession(db: Store, tokenHash: string, now: number): Session | null {
  const row = db.one<{
    user_id: string | null;
    username: string | null;
    station_id: string | null;
    member_id: string | null;
    activity_id: string | null;
  }>(
    `SELECT s.user_id,u.username,s.station_id,s.member_id,p.activity_id FROM sessions s
     LEFT JOIN users u ON u.id=s.user_id LEFT JOIN stations p ON s.station_id=p.id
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
    actorId: row.member_id!,
    activityId: row.activity_id,
    stationId: row.station_id,
  };
}

export function resolveSession(db: Store, tokenHash: string, now: number): Session {
  const session = findSession(db, tokenHash, now);
  if (!session) throw unauthorized();
  return session;
}

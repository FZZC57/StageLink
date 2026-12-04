import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  activityInputSchema,
  joinSchema,
  loginSchema,
  sessionSchema,
  stationInputSchema,
  staffInvitationInputSchema,
  type Session,
} from '@stagelink/contracts';
import { DomainError, forbidden, unauthorized } from '../domain/errors.js';
import { lookupOutcome } from '../domain/commands.js';
import type { Config } from '../config.js';
import type { Store } from '../persistence/store.js';
import type { Hub } from '../realtime/hub.js';
import {
  digest,
  findSession,
  join,
  login,
  registerManager,
  resolveSession,
  revokeSessions,
} from './auth.js';
import { createInvitations, renewInvitation, replaceMember, withdrawInvitation } from './staff.js';
import {
  createActivity,
  createStation,
  listActivities,
  listEvents,
  requireActivity,
  requireManager,
  requireStation,
  snapshot,
} from './activities.js';

const legacyCookie = 'stagelink_session';
const sessionCookies: Record<Session['role'], string> = {
  manager: 'stagelink_manager_session',
  station: 'stagelink_station_session',
};

function cookieSession(db: Store, req: FastifyRequest, cookieName: string, now: number) {
  const secret = req.cookies[cookieName];
  if (!secret || secret.length > 100) return null;
  const hash = digest(secret);
  const session = findSession(db, hash, now);
  return session ? { hash, session, cookieName } : null;
}

export function requestSession(db: Store, req: FastifyRequest, now: number) {
  const rawRole = (req.query as { role?: unknown } | undefined)?.role;
  const requested = sessionSchema.shape.role.optional().safeParse(rawRole);
  if (!requested.success) throw new DomainError('INVALID_INPUT', '工作台身份无效');
  const legacy = cookieSession(db, req, legacyCookie, now);
  function credential(role: Session['role']) {
    const scoped = cookieSession(db, req, sessionCookies[role], now);
    if (scoped?.session.role === role) return scoped;
    if (legacy?.session.role === role) return legacy;
    return null;
  }
  if (requested.data) {
    const selected = credential(requested.data);
    if (!selected) throw unauthorized();
    return selected;
  }
  const manager = credential('manager');
  const station = credential('station');
  if (manager && station) {
    throw new DomainError('ROLE_REQUIRED', '浏览器同时登录了负责人和岗位，请指定工作台身份');
  }
  const selected = manager ?? station;
  if (!selected) throw unauthorized();
  return selected;
}

function readBody<T>(
  schema: { safeParse(input: unknown): { success: true; data: T } | { success: false } },
  body: unknown,
): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new DomainError('INVALID_INPUT', '输入的字段或长度有误');
  return parsed.data;
}

export function registerHttp(app: FastifyInstance, hub: Hub, config: Config, now: () => number) {
  const db = app.db;
  const session = (req: FastifyRequest) => requestSession(db, req, now()).session;
  const cookieOptions = {
    httpOnly: true,
    sameSite: 'strict' as const,
    secure: config.secure,
    path: '/',
  };
  const attempts = new Map<string, { end: number; count: number }>();
  function limit(ip: string, action: string, maximum = 20) {
    const key = action + ':' + ip;
    const time = now();
    let bucket = attempts.get(key);
    if (!bucket || bucket.end <= time) {
      for (const [key, value] of attempts) if (value.end <= time) attempts.delete(key);
      if (attempts.size >= 10000) throw new DomainError('RATE_LIMITED', '请求较多，请稍后重试', 429);
      bucket = { end: time + 60000, count: 0 };
      attempts.set(key, bucket);
    }
    if (++bucket.count > maximum) throw new DomainError('RATE_LIMITED', '尝试次数过多，请稍后重试', 429);
  }
  function existingCredentials(req: FastifyRequest, role: Session['role'], time: number) {
    return [sessionCookies[role], legacyCookie].flatMap((name) => {
      const credential = cookieSession(db, req, name, time);
      return credential?.session.role === role ? [credential] : [];
    });
  }
  function clearLegacy(reply: FastifyReply, previous: ReturnType<typeof existingCredentials>) {
    if (previous.some(({ cookieName }) => cookieName === legacyCookie))
      reply.clearCookie(legacyCookie, cookieOptions);
  }
  function establish(
    reply: FastifyReply,
    secret: string,
    previous: ReturnType<typeof existingCredentials>,
  ) {
    const issued = resolveSession(db, digest(secret), now());
    hub.invalidateSessions();
    reply.setCookie(sessionCookies[issued.role], secret, {
      ...cookieOptions,
      maxAge: Math.floor(config.sessionTtlMs / 1000),
    });
    clearLegacy(reply, previous);
    return issued;
  }
  app.addHook('onRequest', async (req, reply) => {
    if (req.url.startsWith('/api/')) reply.header('Cache-Control', 'no-store');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('X-Content-Type-Options', 'nosniff');
    if (
      !['GET', 'HEAD', 'OPTIONS'].includes(req.method) &&
      !config.allowedOrigins.includes(req.headers.origin ?? '')
    )
      throw forbidden();
  });
  app.get('/api/health', async () => {
    db.one('SELECT 1');
    return { ok: true };
  });
  app.get('/api/session', async (req) => session(req));
  app.post('/api/register', async (req, reply) => {
    limit(req.ip, 'register', 5);
    const time = now();
    const previous = existingCredentials(req, 'manager', time);
    const secret = await registerManager(
      db,
      req.body,
      time,
      config.sessionTtlMs,
      previous.map(({ hash }) => hash),
      config.managerRegistrationCode,
    );
    return reply.code(201).send(establish(reply, secret, previous));
  });
  app.post('/api/login', async (req, reply) => {
    limit(req.ip, 'login');
    const { username, password } = readBody(loginSchema, req.body);
    const time = now();
    const previous = existingCredentials(req, 'manager', time);
    const secret = await login(
      db,
      username,
      password,
      time,
      config.sessionTtlMs,
      previous.map(({ hash }) => hash),
    );
    return establish(reply, secret, previous);
  });
  app.post('/api/join', async (req, reply) => {
    limit(req.ip, 'join');
    const { token, name } = readBody(joinSchema, req.body);
    const time = now();
    const previous = existingCredentials(req, 'station', time);
    const joined = join(
      db,
      token,
      time,
      config.sessionTtlMs,
      name,
      previous.map(({ hash }) => hash),
    );
    const member = establish(reply, joined.secret, previous);
    hub.publish([joined.event]);
    return member;
  });
  app.post('/api/logout', async (req, reply) => {
    const time = now();
    const { session } = requestSession(db, req, time);
    const previous = existingCredentials(req, session.role, time);
    db.write(() =>
      revokeSessions(
        db,
        previous.map(({ hash }) => hash),
      ),
    );
    hub.invalidateSessions();
    reply.clearCookie(sessionCookies[session.role], cookieOptions);
    clearLegacy(reply, previous);
    return reply.code(204).send();
  });
  app.get('/api/activities', async (req) => listActivities(db, session(req)));
  app.post('/api/activities', async (req, reply) => {
    const owner = session(req);
    requireManager(owner);
    const activity = createActivity(db, owner, readBody(activityInputSchema, req.body), now());
    return reply.code(201).send(activity);
  });
  app.post<{ Params: { id: string } }>('/api/activities/:id/stations', async (req, reply) => {
    const owner = session(req);
    requireManager(owner);
    const input = readBody(stationInputSchema, req.body);
    const { station, event } = createStation(
      db,
      owner,
      req.params.id,
      input.name,
      input.description,
      now(),
    );
    hub.publish([event]);
    return reply.code(201).send(station);
  });
  type StationParams = { id: string; sid: string };
  function authorizeInvitations(req: FastifyRequest<{ Params: StationParams }>) {
    const owner = session(req);
    requireManager(owner);
    requireActivity(db, owner, req.params.id);
    requireStation(db, req.params.id, req.params.sid);
  }
  function invitationView(invitation: {
    inviteVersion: string;
    memberId: string;
    name: string;
    token: string;
    expiresAt: number;
  }) {
    const { token, ...details } = invitation;
    return { ...details, url: config.publicBaseUrl + '/join#token=' + token };
  }
  app.post<{ Params: StationParams }>('/api/activities/:id/stations/:sid/invite', async (req) => {
    authorizeInvitations(req);
    const time = now();
    const created = createInvitations(
      db,
      req.params.id,
      req.params.sid,
      1,
      time,
      time + config.inviteTtlMs,
    );
    hub.publish(created.events);
    return invitationView(created.invitations[0]);
  });
  app.post<{ Params: StationParams }>('/api/activities/:id/stations/:sid/invitations', async (req) => {
    authorizeInvitations(req);
    const { count } = readBody(staffInvitationInputSchema, req.body);
    const time = now();
    const created = createInvitations(
      db,
      req.params.id,
      req.params.sid,
      count,
      time,
      time + config.inviteTtlMs,
    );
    hub.publish(created.events);
    return { invitations: created.invitations.map(invitationView) };
  });
  app.post<{ Params: StationParams & { memberId: string } }>(
    '/api/activities/:id/stations/:sid/invitations/:memberId/renew',
    async (req) => {
      authorizeInvitations(req);
      const time = now();
      const renewed = renewInvitation(
        db,
        req.params.id,
        req.params.sid,
        req.params.memberId,
        time,
        time + config.inviteTtlMs,
      );
      hub.publish(renewed.events);
      return invitationView(renewed.invitation);
    },
  );
  app.post<{ Params: StationParams & { memberId: string } }>(
    '/api/activities/:id/stations/:sid/invitations/:memberId/replace',
    async (req) => {
      authorizeInvitations(req);
      const { id, sid, memberId } = req.params;
      const time = now();
      const replaced = replaceMember(db, id, sid, memberId, time, time + config.inviteTtlMs);
      hub.invalidateSessions();
      hub.publish(replaced.events);
      return invitationView(replaced.invitation);
    },
  );
  app.post<{ Params: StationParams & { memberId: string } }>(
    '/api/activities/:id/stations/:sid/invitations/:memberId/withdraw',
    async (req, reply) => {
      authorizeInvitations(req);
      const { id, sid, memberId } = req.params;
      const { events } = withdrawInvitation(db, id, sid, memberId, now());
      hub.publish(events);
      return reply.code(204).send();
    },
  );
  app.get<{ Params: { id: string } }>('/api/activities/:id/snapshot', async (req) => {
    const member = session(req);
    requireActivity(db, member, req.params.id);
    hub.expire(req.params.id);
    return snapshot(db, req.params.id, member, hub.online(req.params.id));
  });
  app.get<{ Params: { id: string; requestId: string } }>(
    '/api/activities/:id/requests/:requestId',
    async (req) => lookupOutcome(db, req.params.id, session(req), req.params.requestId),
  );
  app.get<{ Params: { id: string }; Querystring: { beforeSeq?: string } }>(
    '/api/activities/:id/records',
    async (req) => {
      const member = session(req);
      requireActivity(db, member, req.params.id);
      const cursor = req.query.beforeSeq === undefined ? undefined : Number(req.query.beforeSeq);
      if (cursor !== undefined && (!Number.isSafeInteger(cursor) || cursor < 1))
        throw new DomainError('INVALID_INPUT', '记录游标无效');
      hub.expire(req.params.id);
      return listEvents(db, req.params.id, member, cursor);
    },
  );
}

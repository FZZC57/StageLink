import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  activityInputSchema,
  joinSchema,
  loginSchema,
  stationInputSchema,
  staffInvitationInputSchema,
} from '@stagelink/contracts';
import { DomainError, forbidden, unauthorized } from '../domain/errors.js';
import { lookupOutcome } from '../domain/commands.js';
import type { Config } from '../config.js';
import type { Hub } from '../realtime/hub.js';
import { digest, join, login, resolveSession } from './auth.js';
import { createInvitations, renewInvitation } from './staff.js';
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

const sessionCookie = 'stagelink_session';
export function sessionHash(req: FastifyRequest) {
  const secret = req.cookies[sessionCookie];
  if (!secret || secret.length > 100) throw unauthorized();
  return digest(secret);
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
  const session = (req: FastifyRequest) => resolveSession(db, sessionHash(req), now());
  const attempts = new Map<string, { end: number; count: number }>();
  function limit(ip: string, action: string) {
    const key = action + ':' + ip;
    const time = now();
    let bucket = attempts.get(key);
    if (!bucket || bucket.end <= time) {
      for (const [key, value] of attempts) if (value.end <= time) attempts.delete(key);
      if (attempts.size >= 10000) throw new DomainError('RATE_LIMITED', '请求较多，请稍后重试', 429);
      bucket = { end: time + 60000, count: 0 };
      attempts.set(key, bucket);
    }
    if (++bucket.count > 20) throw new DomainError('RATE_LIMITED', '尝试次数过多，请稍后重试', 429);
  }
  function establish(req: FastifyRequest, reply: FastifyReply, secret: string) {
    const previous = req.cookies[sessionCookie];
    if (previous) db.run('DELETE FROM sessions WHERE token_hash=?', digest(previous));
    hub.invalidateSessions();
    reply.setCookie(sessionCookie, secret, {
      httpOnly: true,
      sameSite: 'strict',
      secure: config.secure,
      path: '/',
      maxAge: Math.floor(config.sessionTtlMs / 1000),
    });
    return resolveSession(db, digest(secret), now());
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
  app.post('/api/login', async (req, reply) => {
    limit(req.ip, 'login');
    const { username, password } = readBody(loginSchema, req.body);
    return establish(req, reply, await login(db, username, password, now(), config.sessionTtlMs));
  });
  app.post('/api/join', async (req, reply) => {
    limit(req.ip, 'join');
    const { token, name } = readBody(joinSchema, req.body);
    const joined = join(db, token, now(), config.sessionTtlMs, name);
    const member = establish(req, reply, joined.secret);
    hub.publish([joined.event]);
    return member;
  });
  app.post('/api/logout', async (req, reply) => {
    db.run('DELETE FROM sessions WHERE token_hash=?', sessionHash(req));
    hub.invalidateSessions();
    reply.clearCookie(sessionCookie, {
      path: '/',
      secure: config.secure,
      httpOnly: true,
      sameSite: 'strict',
    });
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

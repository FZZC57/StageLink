import { expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { createApp } from '../../apps/server/src/app.js';
import { initializeOwner } from '../../apps/server/src/modules/auth.js';

it('生产 Cookie 带安全属性，来源和过期时间由服务端验证', async () => {
  const origin = 'https://stage.example';
  let now = 1000;
  const app = await createApp({
    config: {
      databasePath: ':memory:',
      publicBaseUrl: origin,
      allowedOrigins: [origin],
      secure: true,
      sessionTtlMs: 10000,
    },
    now: () => now,
  });
  try {
    const username = 'owner';
    const password = randomBytes(20).toString('base64url');
    await initializeOwner(app.db, username, password);
    const content = { method: 'POST', url: '/api/login', payload: { username, password } } as const;
    expect((await app.inject(content)).statusCode).toBe(403);
    const loggedIn = await app.inject({ ...content, headers: { origin } });
    expect(loggedIn.statusCode).toBe(200);
    const cookie = loggedIn.cookies[0];
    expect(cookie).toMatchObject({ httpOnly: true, secure: true, sameSite: 'Strict', path: '/' });
    const request = {
      method: 'GET',
      url: '/api/session',
      cookies: { [cookie.name]: cookie.value },
    } as const;
    now += 9999;
    expect((await app.inject(request)).statusCode).toBe(200);
    now++;
    expect((await app.inject(request)).statusCode).toBe(401);
  } finally {
    await app.close();
  }
});

it('同一浏览器的负责人和岗位会话独立，旧 Cookie 只能用于原身份', async () => {
  const origin = 'https://stage.example';
  const headers = { origin };
  const app = await createApp({
    config: { databasePath: ':memory:', publicBaseUrl: origin, allowedOrigins: [origin], secure: true },
  });
  try {
    const username = 'owner';
    const password = randomBytes(20).toString('base64url');
    await initializeOwner(app.db, username, password);
    const login = await app.inject({
      method: 'POST',
      url: '/api/login',
      headers,
      payload: { username, password },
    });
    expect(login.statusCode).toBe(200);
    const manager = login.cookies[0];
    expect(manager.name).toBe('stagelink_manager_session');
    const managerCookies = { [manager.name]: manager.value };
    const legacyManager = { stagelink_session: manager.value };
    const activity = await app.inject({
      method: 'POST',
      url: '/api/activities?role=manager',
      headers,
      cookies: managerCookies,
      payload: { name: '虚构活动' },
    });
    expect(activity.statusCode).toBe(201);
    const stationPath = '/api/activities/' + activity.json<{ id: string }>().id + '/stations';
    const station = await app.inject({
      method: 'POST',
      url: stationPath + '?role=manager',
      headers,
      cookies: legacyManager,
      payload: { name: '虚构岗位' },
    });
    expect(station.statusCode).toBe(201);
    const invite = await app.inject({
      method: 'POST',
      url: stationPath + '/' + station.json<{ id: string }>().id + '/invite?role=manager',
      headers,
      cookies: legacyManager,
      payload: {},
    });
    expect(invite.statusCode).toBe(200);
    const token = new URLSearchParams(new URL(invite.json<{ url: string }>().url).hash.slice(1)).get(
      'token',
    );
    const join = await app.inject({
      method: 'POST',
      url: '/api/join',
      headers,
      cookies: legacyManager,
      payload: { token },
    });
    expect(join.statusCode).toBe(200);
    const worker = join.cookies[0];
    expect(worker).toMatchObject({
      name: 'stagelink_station_session',
      httpOnly: true,
      secure: true,
      sameSite: 'Strict',
      path: '/',
    });
    expect(join.cookies.some(({ name }) => name === 'stagelink_session')).toBe(false);

    const workerCookies = { [worker.name]: worker.value };
    const session = (role: string, cookies: Record<string, string>) =>
      app.inject({ method: 'GET', url: '/api/session?role=' + role, cookies });
    for (const managerCookie of [managerCookies, legacyManager]) {
      const both = { ...managerCookie, ...workerCookies };
      expect((await session('manager', both)).json()).toMatchObject({ role: 'manager' });
      expect((await session('station', both)).json()).toMatchObject({ role: 'station' });
      expect((await app.inject({ method: 'GET', url: '/api/session', cookies: both })).statusCode).toBe(
        400,
      );
    }
    expect((await session('manager', workerCookies)).statusCode).toBe(401);
    expect((await session('station', managerCookies)).statusCode).toBe(401);
    expect((await session('station', legacyManager)).statusCode).toBe(401);

    const both = { ...legacyManager, ...workerCookies };
    const forbidden = await app.inject({
      method: 'POST',
      url: stationPath + '?role=station',
      headers,
      cookies: both,
      payload: { name: '虚构岗位二' },
    });
    expect(forbidden.statusCode).toBe(403);
    const logout = await app.inject({
      method: 'POST',
      url: '/api/logout?role=station',
      headers,
      cookies: both,
      payload: {},
    });
    expect(logout.statusCode).toBe(204);
    expect((await session('station', both)).statusCode).toBe(401);
    expect((await session('manager', both)).json()).toMatchObject({ role: 'manager' });
  } finally {
    await app.close();
  }
});

it('同一来源频繁尝试加入会被限流，窗口结束后重新验证凭据', async () => {
  const origin = 'http://localhost:3000';
  let now = 100;
  const app = await createApp({
    config: { databasePath: ':memory:', allowedOrigins: [origin] },
    now: () => now,
  });
  try {
    const request = {
      method: 'POST',
      url: '/api/join',
      headers: { origin },
      payload: { token: 'unknown' },
    } as const;
    for (let attempt = 0; attempt < 20; attempt++) {
      expect((await app.inject(request)).statusCode).toBe(403);
    }
    expect((await app.inject(request)).statusCode).toBe(429);
    now += 60000;
    expect((await app.inject(request)).statusCode).toBe(403);
  } finally {
    await app.close();
  }
});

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

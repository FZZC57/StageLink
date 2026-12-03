import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createApp } from '../../apps/server/src/app.js';

const origin = 'https://stage.example';
let app: Awaited<ReturnType<typeof createApp>>;
let now: number;

beforeEach(async () => {
  now = 1000;
  app = await createApp({
    config: { databasePath: ':memory:', publicBaseUrl: origin, allowedOrigins: [origin], secure: true },
    now: () => now,
  });
});

afterEach(async () => app.close());

function register(username: string, password: string, remoteAddress = '127.0.0.1') {
  return app.inject({
    method: 'POST',
    url: '/api/register',
    headers: { origin },
    remoteAddress,
    payload: { username, password },
  });
}

it('注册检查来源并在账号与口令的长度边界签发负责人会话', async () => {
  for (const headers of [{}, { origin: 'https://other.example' }]) {
    const response = await app.inject({
      method: 'POST',
      url: '/api/register',
      headers,
      payload: { username: '虚构账号', password: 'x'.repeat(10) },
    });
    expect(response.statusCode).toBe(403);
    expect(response.cookies).toHaveLength(0);
  }
  for (const [username, password] of [
    ['   ', 'x'.repeat(10)],
    ['a'.repeat(81), 'x'.repeat(10)],
    ['虚构账号', 'x'.repeat(9)],
    ['虚构账号', 'x'.repeat(201)],
  ]) {
    const rejected = await register(username, password);
    expect(rejected.statusCode).toBe(400);
    expect(rejected.json()).toMatchObject({ code: 'INVALID_INPUT' });
  }
  for (const [username, password] of [
    ['甲', 'x'.repeat(10)],
    ['乙'.repeat(80), 'x'.repeat(200)],
  ]) {
    const created = await register(username, password, '127.0.0.2');
    expect(created.statusCode).toBe(201);
    expect(created.cookies).toHaveLength(1);
    const cookie = created.cookies[0];
    expect(cookie).toMatchObject({
      name: 'stagelink_manager_session',
      httpOnly: true,
      sameSite: 'Strict',
      secure: true,
      path: '/',
    });
    const current = await app.inject({
      method: 'GET',
      url: '/api/session?role=manager',
      cookies: { [cookie.name]: cookie.value },
    });
    expect(current.statusCode).toBe(200);
    expect(current.json()).toMatchObject({ role: 'manager', username, actorId: expect.any(String) });
    expect(current.json()).toEqual(created.json());
  }
});

it('两个同时提交的同名注册只成功一次，后续同名请求也不会改动原账号', async () => {
  const username = '虚构讲座负责人';
  const passwords = [randomBytes(12).toString('hex'), randomBytes(12).toString('hex')];
  const replies = await Promise.all(passwords.map((password) => register(username, password)));
  expect(replies.map((reply) => reply.statusCode).sort()).toEqual([201, 409]);
  const duplicate = await register(' ' + username + ' ', passwords[0]);
  expect(duplicate.statusCode).toBe(409);
  expect(duplicate.json()).toMatchObject({ code: 'USERNAME_TAKEN' });
  expect(duplicate.cookies).toHaveLength(0);
  for (const [index, reply] of replies.entries()) {
    const login = await app.inject({
      method: 'POST',
      url: '/api/login',
      headers: { origin },
      payload: { username, password: passwords[index] },
    });
    expect(login.statusCode).toBe(reply.statusCode === 201 ? 200 : 401);
    if (reply.statusCode === 201) expect(login.json()).toEqual(reply.json());
  }
});

it('每个来源 IP 在一分钟内可尝试注册五次，登录仍可用', async () => {
  const username = '虚构活动负责人';
  const password = randomBytes(12).toString('hex');
  expect((await register(username, password)).statusCode).toBe(201);
  for (let attempt = 1; attempt < 5; attempt++) {
    expect((await register(username, password)).statusCode).toBe(409);
  }
  const limited = await register('虚构新用户', password);
  expect(limited.statusCode).toBe(429);
  expect(limited.json()).toMatchObject({ code: 'RATE_LIMITED' });
  const login = await app.inject({
    method: 'POST',
    url: '/api/login',
    headers: { origin },
    payload: { username, password },
  });
  expect(login.statusCode).toBe(200);
  expect((await register('另一虚构用户', password, '127.0.0.2')).statusCode).toBe(201);
  now += 60_000;
  expect((await register('虚构新用户', password)).statusCode).toBe(201);
});

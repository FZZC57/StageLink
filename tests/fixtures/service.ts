import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../../apps/server/src/app.js';
import { initializeOwner } from '../../apps/server/src/modules/auth.js';

async function availablePort() {
  const listener = createServer();
  await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve));
  const address = listener.address();
  if (!address || typeof address === 'string') throw new Error('测试服务端口不可用');
  await new Promise<void>((resolve, reject) =>
    listener.close((error) => (error ? reject(error) : resolve())),
  );
  return address.port;
}

export async function startService(options: { managerRegistrationCode?: string } = {}) {
  const port = await availablePort();
  const origin = 'http://127.0.0.1:' + port;
  const directory = mkdtempSync(join(tmpdir(), 'stagelink-test-'));
  const password = randomBytes(18).toString('base64url');
  const username = 'dispatch';
  const databasePath = join(directory, 'test.sqlite');
  let time = Date.now();
  async function open() {
    const app = await createApp({
      config: {
        databasePath,
        managerRegistrationCode: options.managerRegistrationCode,
        publicBaseUrl: origin,
        allowedOrigins: [origin],
        secure: false,
        syncIntervalMs: 350,
        heartbeatMs: 250,
        heartbeatTimeoutMs: 2500,
      },
      now: () => time,
    });
    await app.listen({ host: '127.0.0.1', port });
    return app;
  }
  let app = await open();
  await initializeOwner(app.db, username, password);

  async function http(path: string, body?: unknown, cookie?: string, from = origin) {
    const headers: Record<string, string> = { origin: from, connection: 'close' };
    if (cookie) headers.cookie = cookie;
    if (body !== undefined) headers['content-type'] = 'application/json';
    return fetch(new URL(path, origin), {
      headers,
      method: body === undefined ? 'GET' : 'POST',
      body: JSON.stringify(body),
    });
  }

  async function session(path: string, body: unknown) {
    const response = await http(path, body);
    if (!response.ok) throw new Error(path + ' HTTP ' + response.status + ' ' + (await response.text()));
    const cookie = response.headers.get('set-cookie')?.split(';')[0];
    if (!cookie) throw new Error('服务端没有签发会话');
    return cookie;
  }

  async function json<T>(path: string, body: unknown, cookie: string): Promise<T> {
    const response = await http(path, body, cookie);
    if (!response.ok) throw new Error(path + ' HTTP ' + response.status + ' ' + (await response.text()));
    return response.json() as Promise<T>;
  }

  const owner = await session('/api/login', { username, password });
  async function activity(name: string, kind: string) {
    return json<{ id: string }>(
      '/api/activities',
      { name, kind, location: '校内', description: '' },
      owner,
    );
  }
  async function station(activityId: string, name: string) {
    const path = '/api/activities/' + activityId + '/stations';
    const result = await json<{ id: string }>(path, { name, description: '' }, owner);
    const invitation = await json<{ url: string }>(path + '/' + result.id + '/invite', {}, owner);
    const token = new URLSearchParams(new URL(invitation.url).hash.slice(1)).get('token');
    if (!token) throw new Error('邀请链接缺少一次性凭据');
    return { ...result, token, url: invitation.url, join: () => session('/api/join', { token }) };
  }

  return {
    origin,
    password,
    username,
    owner,
    http,
    json,
    activity,
    station,
    databasePath,
    sockets: () => [...app.websocketServer.clients],
    now: () => time,
    at: (value: number) => {
      time = value;
    },
    async restart() {
      await app.close();
      app = await open();
    },
    async close() {
      try {
        await app.close();
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    },
  };
}

export type TestService = Awaited<ReturnType<typeof startService>>;

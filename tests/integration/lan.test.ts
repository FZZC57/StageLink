import { randomBytes } from 'node:crypto';
import type { NetworkInterfaceInfo } from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { serverMessageSchema, type Snapshot } from '@stagelink/contracts';
import type { WebSocket } from 'ws';
import { createApp } from '../../apps/server/src/app.js';
import type { Config } from '../../apps/server/src/config.js';
import { initializeOwner } from '../../apps/server/src/modules/auth.js';
import { lanConfig } from '../../apps/server/src/network.js';

// 全部活动、账号和 LAN 网卡均为虚构数据。使用进程内 HTTP/WS 注入，不监听端口，
// 证明配置与授权衔接正确；不代表手机、路由器或防火墙已完成真机验证。
const lanOrigin = 'http://192.168.8.24:4321';
const originalOrigin = 'http://stage.example:4321';
const interfaces = {
  en0: [
    {
      address: '192.168.8.24',
      family: 'IPv4',
      netmask: '255.255.255.0',
      cidr: '192.168.8.24/24',
      mac: '00:00:00:00:00:00',
      internal: false,
    } as NetworkInterfaceInfo,
  ],
};
const baseConfig: Config = {
  host: '127.0.0.1',
  port: 4321,
  publicBaseUrl: 'http://localhost:4321',
  allowedOrigins: [originalOrigin],
  secure: false,
  databasePath: ':memory:',
  webRoot: '/unused-test-web-root',
  syncIntervalMs: 30000,
  heartbeatMs: 15000,
  heartbeatTimeoutMs: 45000,
  sessionTtlMs: 43200000,
  inviteTtlMs: 1800000,
};

describe('LAN 配置下邀请地址和 HTTP/WebSocket 授权', () => {
  let app: Awaited<ReturnType<typeof createApp>>;
  let sockets: WebSocket[];
  let password: string;
  const username = 'fictional-lan-owner';

  beforeEach(async () => {
    vi.stubEnv('LAN_IP', '');
    sockets = [];
    password = randomBytes(20).toString('base64url');
    app = await createApp({ config: lanConfig(baseConfig, interfaces) });
    await app.ready();
    await initializeOwner(app.db, username, password);
  });

  afterEach(async () => {
    for (const socket of sockets) socket.terminate();
    await app.close();
    vi.unstubAllEnvs();
  });

  async function login(origin: string) {
    return app.inject({
      method: 'POST',
      url: '/api/login',
      headers: { origin },
      payload: { username, password },
    });
  }

  async function room() {
    const response = await login(lanOrigin);
    expect(response.statusCode).toBe(200);
    const ownerCookie = response.cookies[0].name + '=' + response.cookies[0].value;
    const headers = { origin: lanOrigin, cookie: ownerCookie };
    const activityResponse = await app.inject({
      method: 'POST',
      url: '/api/activities',
      headers,
      payload: { name: '虚构局域网演练', kind: '虚构测试', location: '', description: '' },
    });
    expect(activityResponse.statusCode).toBe(201);
    const activityId = activityResponse.json<{ id: string }>().id;
    const stationResponse = await app.inject({
      method: 'POST',
      url: '/api/activities/' + activityId + '/stations',
      headers,
      payload: { name: '虚构签到岗', description: '' },
    });
    expect(stationResponse.statusCode).toBe(201);
    return { activityId, stationId: stationResponse.json<{ id: string }>().id, ownerCookie, headers };
  }

  async function openSnapshot(activityId: string, cookie: string, origin: string) {
    let resolve!: (snapshot: Snapshot) => void;
    let reject!: (error: unknown) => void;
    const initial = new Promise<Snapshot>((onResolve, onReject) => {
      resolve = onResolve;
      reject = onReject;
    });
    const socket = await app.injectWS(
      '/ws?activityId=' + activityId,
      { headers: { origin, cookie } },
      {
        onInit(ws) {
          ws.once('message', (raw) => {
            try {
              const frame = serverMessageSchema.parse(JSON.parse(raw.toString()));
              if (frame.type !== 'snapshot') throw new Error('首次消息应是授权快照');
              resolve(frame.snapshot);
            } catch (error) {
              reject(error);
            }
          });
        },
      },
    );
    sockets.push(socket);
    return initial;
  }

  it('手机来源可登录，邀请使用选定 LAN 地址；原有来源与本机来源仍可使用', async () => {
    const { activityId, stationId, headers } = await room();
    const invitation = await app.inject({
      method: 'POST',
      url: '/api/activities/' + activityId + '/stations/' + stationId + '/invite',
      headers,
      payload: {},
    });
    expect(invitation.statusCode).toBe(200);
    const inviteUrl = new URL(invitation.json<{ url: string }>().url);
    expect(inviteUrl.origin).toBe(lanOrigin);
    expect(inviteUrl.pathname).toBe('/join');
    expect(inviteUrl.hash).toMatch(/^#token=.+/);
    expect(inviteUrl.hostname).not.toBe('localhost');
    expect(inviteUrl.hostname).not.toBe('0.0.0.0');
    for (const origin of [originalOrigin, 'http://localhost:4321', 'http://127.0.0.1:4321']) {
      const loggedIn = await login(origin);
      expect(loggedIn.statusCode).toBe(200);
      expect(loggedIn.cookies[0]).toMatchObject({ httpOnly: true, sameSite: 'Strict', path: '/' });
      expect(loggedIn.cookies[0].secure).not.toBe(true);
    }
  });

  it('LAN 模式仍检查 HTTP 与 WS 的精确 Origin、会话和活动权限', async () => {
    const { activityId, stationId, ownerCookie, headers } = await room();
    expect((await openSnapshot(activityId, ownerCookie, lanOrigin)).activity.id).toBe(activityId);
    expect((await openSnapshot(activityId, ownerCookie, originalOrigin)).activity.id).toBe(activityId);

    const path = '/ws?activityId=' + activityId;
    for (const origin of [
      'https://unrelated.example',
      'http://192.168.8.24:4322',
      'http://192.168.8.24.attacker.example:4321',
      'http://192.168.8.24:4321/extra',
      undefined,
    ]) {
      const deniedHeaders: Record<string, string> = { cookie: ownerCookie };
      if (origin !== undefined) deniedHeaders.origin = origin;
      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/api/activities',
            headers: deniedHeaders,
            payload: { name: '不应创建的虚构活动' },
          })
        ).statusCode,
      ).toBe(403);
      await expect(app.injectWS(path, { headers: deniedHeaders })).rejects.toThrow(/403/);
    }
    await expect(app.injectWS(path, { headers: { origin: lanOrigin } })).rejects.toThrow(/401/);

    const invitation = await app.inject({
      method: 'POST',
      url: '/api/activities/' + activityId + '/stations/' + stationId + '/invite',
      headers,
      payload: {},
    });
    const token = new URLSearchParams(new URL(invitation.json<{ url: string }>().url).hash.slice(1)).get(
      'token',
    );
    const joined = await app.inject({
      method: 'POST',
      url: '/api/join',
      headers: { origin: lanOrigin },
      payload: { token },
    });
    expect(joined.statusCode).toBe(200);
    const stationCookie = joined.cookies[0].name + '=' + joined.cookies[0].value;
    expect(
      (await openSnapshot(activityId, stationCookie, lanOrigin)).stations.map((station) => station.id),
    ).toEqual([stationId]);
    const other = await app.inject({
      method: 'POST',
      url: '/api/activities',
      headers,
      payload: { name: '虚构另一活动' },
    });
    const otherId = other.json<{ id: string }>().id;
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/activities/' + otherId + '/snapshot',
          headers: { cookie: stationCookie },
        })
      ).statusCode,
    ).toBe(403);
    await expect(
      app.injectWS('/ws?activityId=' + otherId, {
        headers: { origin: lanOrigin, cookie: stationCookie },
      }),
    ).rejects.toThrow(/403/);
  });
});

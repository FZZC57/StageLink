import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Peer } from './fixtures/peer.js';

const count = 20;
const host = '127.0.0.1';
const reservation = createServer().listen(0, host);
await once(reservation, 'listening');
const address = reservation.address();
assert(address && typeof address !== 'string');
const origin = 'http://' + host + ':' + address.port;
await new Promise<void>((resolve) => reservation.close(() => resolve()));
const directory = await mkdtemp(join(tmpdir(), 'stagelink-receipts-'));
const registrationCode = randomBytes(16).toString('hex');
const peers: Peer[] = [];
const server = spawn(process.execPath, ['apps/server/dist/index.js'], {
  stdio: 'inherit',
  env: {
    ...process.env,
    HOST: host,
    PORT: String(address.port),
    NODE_ENV: 'test',
    DATABASE_PATH: join(directory, 'trial.sqlite'),
    PUBLIC_BASE_URL: origin,
    ALLOWED_ORIGINS: origin,
    MANAGER_REGISTRATION_CODE: registrationCode,
    SYNC_INTERVAL_MS: '30000',
    HEARTBEAT_INTERVAL_MS: '15000',
    HEARTBEAT_TIMEOUT_MS: '45000',
  },
});
const stopped = once(server, 'exit');

async function post(path: string, data: unknown, cookie = '') {
  const response = await fetch(origin + '/api/' + path, {
    method: 'POST',
    headers: { origin, cookie, 'content-type': 'application/json' },
    body: JSON.stringify(data),
    signal: AbortSignal.timeout(5000),
  });
  assert(response.ok, path + ' HTTP ' + response.status);
  return response;
}

async function session(path: string, data: unknown) {
  const response = await post(path, data);
  const cookie = response.headers.get('set-cookie')?.split(';')[0];
  assert(cookie);
  await response.arrayBuffer();
  return cookie;
}

async function connect(id: string, cookie: string) {
  const peer = await Peer.connect({ origin }, id, cookie);
  peers.push(peer);
  return peer;
}

async function runTrial() {
  const cookie = await session('register', {
    username: '虚构回执实验负责人',
    password: randomBytes(16).toString('hex'),
    registrationCode,
  });
  const activity = await post(
    'activities',
    { name: '虚构回执实验', kind: '测试', location: '本机', description: '' },
    cookie,
  );
  const { id: activityId } = await activity.json();
  const path = 'activities/' + activityId + '/stations';
  const station = await post(path, { name: '虚构主持岗', description: '' }, cookie);
  const { id: stationId } = await station.json();
  const batch = await post(path + '/' + stationId + '/invitations', { count }, cookie);
  const { invitations }: { invitations: { url: string; memberId: string }[] } = await batch.json();
  const members = new Set(invitations.map((item) => item.memberId));
  assert.equal(members.size, count);
  const manager = await connect(activityId, cookie);
  const crew: Peer[] = [];
  for (const invitation of invitations) {
    const token = new URLSearchParams(new URL(invitation.url).hash.slice(1)).get('token');
    const staff = await session('join', { token, name: '虚构主持人' + (crew.length + 1) });
    crew.push(await connect(activityId, staff));
  }

  const results = [];
  for (let round = 1; round <= 3; round++) {
    const task = manager.message('publish', { stationIds: [stationId], text: '虚构测试任务 ' + round });
    const { commandId, ok } = await manager.submit(task);
    assert(ok && commandId);
    // 全员收到本轮指令后再计时，排除登录、握手和发令的开销。
    await Promise.all(
      crew.map((p) => p.wait((f) => !!f.snapshot?.tasks.some((t) => t.id === commandId))),
    );
    const requests = crew.map((p) => p.message('ack', { commandId }));
    const complete = manager
      .wait((f) => {
        const rows = f.snapshot?.tasks.find((t) => t.id === commandId)?.memberReceipts;
        return rows?.length === count && rows.every((row) => typeof row.acknowledgedAt === 'number');
      }, manager.frames.length)
      .then((frame) => ({ frame, time: performance.now() }));
    const start = performance.now();
    const replies = crew.map((p, i) =>
      p.submit(requests[i]).then((reply) => ({ reply, time: performance.now() })),
    );
    const sent = performance.now();
    const [view, responses] = await Promise.all([complete, Promise.all(replies)]);
    const rows = view.frame.snapshot!.tasks.find((t) => t.id === commandId)!.memberReceipts!;
    assert.deepEqual(new Set(rows.map((row) => row.memberId)), members);
    for (const { reply } of responses) assert(reply.ok && reply.commandId === commandId);
    assert(peers.every((p) => p.socket.readyState === p.socket.OPEN));
    results.push({
      round,
      sendMs: Number((sent - start).toFixed(2)),
      receipts: rows.length,
      managerMs: Math.round(view.time - start),
      lastReplyMs: Math.round(Math.max(...responses.map((r) => r.time)) - start),
    });
    for (const peer of peers) peer.frames.length = 0;
  }
  console.log(JSON.stringify({ node: process.version, connections: peers.length, results }, null, 2));
}

try {
  let ready = false;
  for (let attempt = 0; attempt < 100 && server.exitCode === null; attempt++) {
    ready = await fetch(origin + '/api/health', { signal: AbortSignal.timeout(1000) }).then(
      (r) => r.ok,
      () => false,
    );
    if (ready) break;
    await delay(100);
  }
  assert(ready, '未能启动测试服务，请先运行 npm run build');
  await runTrial();
} finally {
  await Promise.all(peers.map((p) => p.close()));
  if (server.exitCode === null) server.kill();
  await stopped;
  await rm(directory, { recursive: true, force: true, maxRetries: 3 });
}

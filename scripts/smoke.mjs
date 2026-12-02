import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const directory = await mkdtemp(join(tmpdir(), 'stagelink-smoke-'));
const backup = join(directory, 'backup.sqlite');
const reservation = createServer();
reservation.listen(0, '127.0.0.1');
await once(reservation, 'listening');
const port = reservation.address().port;
await new Promise((resolve) => reservation.close(resolve));
const origin = 'http://127.0.0.1:' + port;
const env = {
  ...process.env,
  DATABASE_PATH: join(directory, 'fresh.sqlite'),
  ADMIN_USERNAME: 'demo',
  ADMIN_PASSWORD: randomBytes(20).toString('hex'),
  HOST: '127.0.0.1',
  PORT: String(port),
  NODE_ENV: 'test',
  PUBLIC_BASE_URL: origin,
  ALLOWED_ORIGINS: origin,
};

function npmRun(script, args = []) {
  const child = spawnSync(process.execPath, [process.env.npm_execpath, 'run', script, '--', ...args], {
    env,
    encoding: 'utf8',
    timeout: 30000,
  });
  if (child.status !== 0) throw new Error(child.stderr || child.stdout || child.error?.message);
}

async function withServer(check) {
  const child = spawn(process.execPath, ['apps/server/dist/index.js'], { env, stdio: 'inherit' });
  const stopped = once(child, 'exit');
  try {
    let ready = false;
    for (let attempt = 0; attempt < 50; attempt++) {
      if (child.exitCode !== null) throw new Error('启动失败');
      ready = await fetch(origin + '/api/health').then(
        (r) => r.ok,
        () => false,
      );
      if (ready) break;
      await delay(100);
    }
    assert.ok(ready, '健康检查');
    await check();
  } finally {
    if (child.exitCode === null) child.kill();
    await stopped;
  }
}

try {
  npmRun('db:migrate');
  npmRun('db:migrate');
  npmRun('db:init');
  npmRun('db:seed');
  npmRun('db:seed');
  let cookie;
  let activities;
  async function list() {
    const response = await fetch(origin + '/api/activities', { headers: { cookie } });
    assert.equal(response.status, 200);
    return response.json();
  }
  await withServer(async () => {
    const page = await fetch(origin + '/join', { headers: { Accept: 'text/html' } });
    assert.equal(page.status, 200);
    assert.match(await page.text(), /<script[^>]+src="\/assets\//);
    const response = await fetch(origin + '/api/login', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: env.ADMIN_USERNAME, password: env.ADMIN_PASSWORD }),
    });
    assert.equal(response.status, 200);
    cookie = response.headers.get('set-cookie').split(';')[0];
    activities = await list();
    assert.deepEqual(activities.map((a) => a.name).sort(), ['校园讲座', '迎新活动'].sort());
    npmRun('db:backup', [backup]);
  });
  env.DATABASE_PATH = backup;
  await withServer(async () => assert.deepEqual(await list(), activities));
  console.log('通过：迁移 → 初始化 → 重复载入示例 → 构建版登录 → 在线备份 → 使用备份重启');
} finally {
  await rm(directory, { recursive: true, force: true });
}

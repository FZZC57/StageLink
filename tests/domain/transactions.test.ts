import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import Database from 'better-sqlite3';
import type { Operation, Session } from '@stagelink/contracts';
import { operationSchema } from '@stagelink/contracts';
import { Store } from '../../apps/server/src/persistence/store.js';
import { migrations } from '../../apps/server/src/persistence/schema.js';
import { applyOperation } from '../../apps/server/src/domain/commands.js';
import { createActivity, createStation, snapshot } from '../../apps/server/src/modules/activities.js';

let directory: string;
let path: string;
let db: Store;
const owner: Session = { role: 'manager', actorId: 'owner', activityId: null, stationId: null };
const activityInput = {
  name: '运动会',
  kind: '比赛',
  location: '操场',
  description: '',
  startsAt: null,
};

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'stagelink-domain-'));
  path = join(directory, 'state.sqlite');
  db = new Store(path);
  db.run('INSERT INTO users VALUES(?,?,?)', owner.actorId, '负责人', 'unused-in-domain-test');
});
afterEach(() => {
  if (db.connection.open) db.close();
  rmSync(directory, { recursive: true, force: true });
});

it('提交日志写入失败，指令、目标、活动水位和幂等结果一起回滚', () => {
  const activity = createActivity(db, owner, activityInput, 10);
  const { station } = createStation(db, owner, activity.id, '检录', '', 20);
  const message: Operation = {
    type: 'publish',
    requestId: 'r1',
    activityId: activity.id,
    protocolVersion: 1,
    payload: { text: '检查赛道', stationId: station.id },
  };
  db.connection.exec(`CREATE TEMP TRIGGER reject_event BEFORE INSERT ON events
    WHEN NEW.type='command.published' BEGIN SELECT RAISE(ABORT, 'test event write failure'); END;`);
  expect(() => applyOperation(db, message, owner, () => 30)).toThrow('test event write failure');
  for (const table of ['commands', 'command_targets', 'requests']) {
    expect(db.one<{ n: number }>('SELECT count(*) AS n FROM ' + table)?.n).toBe(0);
  }
  expect(db.one('SELECT seq FROM activities WHERE id=?', activity.id)).toEqual({ seq: 2 });
  db.connection.exec('DROP TRIGGER reject_event');
  const retry = applyOperation(db, message, owner, () => 40);
  expect(retry.result.ok).toBe(true);
  expect(retry.events.map((e) => e.seq)).toEqual([3]);
});

it('SQLite 拒绝同活动的重名岗位和跨活动的指令目标', () => {
  const one = createActivity(db, owner, activityInput, 10);
  const two = createActivity(db, owner, { ...activityInput, name: '艺术节' }, 10);
  const first = createStation(db, owner, one.id, '引导', '', 20).station;
  const other = createStation(db, owner, two.id, '引导', '', 20).station;
  expect(() => db.run("INSERT INTO stations VALUES('new',?,'引导','','NOT_READY','')", one.id)).toThrow(
    /UNIQUE/,
  );
  const command = applyOperation(
    db,
    {
      type: 'publish',
      requestId: 'r',
      activityId: one.id,
      protocolVersion: 1,
      payload: { text: '引导下一组', stationId: first.id },
    },
    owner,
    () => 30,
  );
  expect(() =>
    db.run(
      "INSERT INTO command_targets(activity_id,command_id,station_id,status) VALUES(?,?,?,'PENDING')",
      one.id,
      command.result.commandId!,
      other.id,
    ),
  ).toThrow(/FOREIGN KEY/);
  expect(() =>
    db.run(
      "INSERT INTO command_targets(activity_id,command_id,station_id,status) VALUES(?,?,?,'PENDING')",
      one.id,
      command.result.commandId!,
      first.id,
    ),
  ).toThrow(/UNIQUE/);
});

it('群发遇到无效目标时不留下指令、目标或事件，重试仍返回已记录的拒绝', () => {
  const activity = createActivity(db, owner, { ...activityInput, name: '虚构运动会' }, 10);
  const { station } = createStation(db, owner, activity.id, '器材', '', 20);
  const publish: Operation = {
    type: 'publish',
    protocolVersion: 1,
    activityId: activity.id,
    requestId: 'invalid-targets',
    payload: { text: '核对物资', stationIds: [station.id, 'unknown-station'] },
  };
  const baseline = snapshot(db, activity.id, owner, []);
  const rejected = applyOperation(db, publish, owner, () => 30);
  expect(rejected.result.ok).toBe(false);
  expect(rejected.events).toEqual([]);
  expect(applyOperation(db, publish, owner, () => 40)).toEqual(rejected);
  expect(db.one('SELECT count(*) AS n FROM commands')).toEqual({ n: 0 });
  expect(db.one('SELECT count(*) AS n FROM command_targets')).toEqual({ n: 0 });
  expect(db.one('SELECT count(*) AS n FROM requests')).toEqual({ n: 1 });
  expect(snapshot(db, activity.id, owner, [])).toEqual(baseline);
  for (const stationIds of [
    [],
    [station.id, station.id],
    Array.from({ length: 51 }, (_, i) => 's' + i),
  ]) {
    expect(
      operationSchema.safeParse({ ...publish, payload: { text: '核对物资', stationIds } }).success,
    ).toBe(false);
  }
});

it('旧库升级后保留单岗回执及原请求结果，仍可继续完成', () => {
  const previousFile = join(directory, 'v1.sqlite');
  const previous = new Database(previousFile);
  const result = { ok: true, commandId: 'command' };
  const fingerprint = createHash('sha256')
    .update(
      JSON.stringify([
        'publish',
        [
          ['stationId', 'station'],
          ['text', '核对签到表'],
        ],
      ]),
    )
    .digest('hex');
  try {
    previous.exec(migrations[0]);
    previous.pragma('user_version = 1');
    previous.exec(`
      INSERT INTO users VALUES('owner','负责人','fixture');
      INSERT INTO activities VALUES('activity','owner','虚构讲座','','','','',1);
      INSERT INTO stations VALUES('station','activity','签到','','READY','');
      INSERT INTO commands VALUES('command','activity','核对签到表',NULL,10);
      INSERT INTO command_targets VALUES('activity','command','station','ACKNOWLEDGED',15,NULL);
    `);
    previous
      .prepare('INSERT INTO requests VALUES(?,?,?,?,?)')
      .run('activity', 'manager/owner', 'published-before-upgrade', fingerprint, JSON.stringify(result));
  } finally {
    previous.close();
  }
  db.close();
  db = new Store(previousFile);
  expect(db.connection.pragma('foreign_key_check')).toEqual([]);
  expect(snapshot(db, 'activity', owner, []).tasks).toMatchObject([
    { id: 'command', stationId: 'station', state: 'ACKNOWLEDGED', acknowledgedAt: 15 },
  ]);
  const legacy: Operation = {
    protocolVersion: 1,
    activityId: 'activity',
    requestId: 'published-before-upgrade',
    type: 'publish',
    payload: { stationId: 'station', text: '核对签到表' },
  };
  expect(applyOperation(db, legacy, owner, () => 20)).toEqual({ result, events: [] });
  const member: Session = {
    role: 'station',
    actorId: 'station',
    activityId: 'activity',
    stationId: 'station',
  };
  expect(
    applyOperation(
      db,
      {
        protocolVersion: 1,
        activityId: 'activity',
        requestId: 'complete-after-upgrade',
        type: 'complete',
        payload: { commandId: 'command' },
      },
      member,
      () => 25,
    ).result.ok,
  ).toBe(true);
  expect(snapshot(db, 'activity', owner, []).tasks).toMatchObject([
    { id: 'command', state: 'COMPLETED', acknowledgedAt: 15, completedAt: 25 },
  ]);
});

it('重复打开数据库保留已有行，拒绝用旧程序打开未来的迁移版本', () => {
  const version = db.connection.pragma('user_version', { simple: true });
  const activity = createActivity(db, owner, activityInput, 10);
  db.close();
  db = new Store(path);
  expect(db.connection.pragma('user_version', { simple: true })).toBe(version);
  expect(db.one('SELECT name FROM activities WHERE id=?', activity.id)).toEqual({ name: '运动会' });
  db.connection.pragma('user_version = 999');
  db.close();
  expect(() => new Store(path)).toThrow('数据库版本高于当前程序');
});

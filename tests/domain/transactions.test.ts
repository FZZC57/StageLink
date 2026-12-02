import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Operation, Session } from '@stagelink/contracts';
import { Store } from '../../apps/server/src/persistence/store.js';
import { applyOperation } from '../../apps/server/src/domain/commands.js';
import { createActivity, createStation } from '../../apps/server/src/modules/activities.js';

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
      "INSERT INTO command_targets VALUES(?,?,?,'PENDING',NULL,NULL)",
      one.id,
      command.result.commandId!,
      other.id,
    ),
  ).toThrow(/FOREIGN KEY/);
  expect(() =>
    db.run(
      "INSERT INTO command_targets VALUES(?,?,?,'PENDING',NULL,NULL)",
      one.id,
      command.result.commandId!,
      first.id,
    ),
  ).toThrow(/UNIQUE/);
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

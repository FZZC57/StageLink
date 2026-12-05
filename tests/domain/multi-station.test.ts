import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  MAX_COMMAND_TARGETS,
  operationSchema,
  type Operation,
  type Session,
} from '@stagelink/contracts';
import { applyOperation, expirePending } from '../../apps/server/src/domain/commands.js';
import { createActivity, createStation, snapshot } from '../../apps/server/src/modules/activities.js';
import { removeStation } from '../../apps/server/src/modules/station-removal.js';
import { Store } from '../../apps/server/src/persistence/store.js';

// 本文件的活动、岗位、账号和指令均为虚构测试数据。
describe('多岗位发令的事务与幂等', () => {
  let directory: string;
  let path: string;
  let db: Store;
  let activityId: string;
  let stationIds: string[];
  const owner: Session = { role: 'manager', actorId: 'owner', activityId: null, stationId: null };

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'stagelink-multi-'));
    path = join(directory, 'state.sqlite');
    db = new Store(path);
    db.run('INSERT INTO users VALUES(?,?,?)', owner.actorId, '虚构负责人', 'unused-in-test');
    const activity = createActivity(
      db,
      owner,
      { name: '虚构入口演练', kind: '演练', location: '虚构会场', description: '', startsAt: null },
      10,
    );
    activityId = activity.id;
    stationIds = ['签到岗', '引导岗', '器材岗'].map(
      (name) => createStation(db, owner, activityId, name, '虚构岗位', 20).station.id,
    );
  });

  afterEach(() => {
    if (db.connection.open) db.close();
    rmSync(directory, { recursive: true, force: true });
  });

  function operation(payload: unknown, requestId = 'publish-1'): Operation {
    return operationSchema.parse({
      protocolVersion: 1,
      type: 'publish',
      requestId,
      activityId,
      payload,
    });
  }

  function worker(stationId: string): Session {
    return { role: 'station', actorId: stationId, activityId, stationId };
  }

  function receipt(type: 'ack' | 'complete', commandId: string, requestId: string): Operation {
    return { protocolVersion: 1, type, requestId, activityId, payload: { commandId } };
  }

  it('改令保留完成岗，替代指令重新接单，重复请求不重复发令', () => {
    const id = applyOperation(db, operation({ stationIds, text: '东门签到' }), owner, () => 30).result
      .commandId!;
    applyOperation(db, receipt('ack', id, 'ack'), worker(stationIds[0]), () => 31);
    applyOperation(db, receipt('complete', id, 'done'), worker(stationIds[0]), () => 32);
    const revise: Operation = {
      protocolVersion: 1,
      type: 'revise',
      activityId,
      requestId: 'rev',
      payload: { commandId: id, reason: '场地更换', replacement: '西门签到' },
    };
    const denied = applyOperation(db, revise, worker(stationIds[1]), () => 32);
    expect(denied.result).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    expect(denied.events).toEqual([]);
    const next = applyOperation(db, revise, owner, () => 33).result;
    expect(next.ok).toBe(true);
    expect(applyOperation(db, revise, owner, () => 34).result).toEqual(next);
    const tasks = snapshot(db, activityId, owner, []).tasks;
    expect(tasks.filter((t) => t.id === next.commandId).map((t) => t.state)).toEqual([
      'PENDING',
      'PENDING',
    ]);
    expect(tasks.filter((t) => t.id === id && t.state === 'CANCELLED')).toHaveLength(2);
    expect(tasks.find((t) => t.id === id && t.stationId === stationIds[0])?.state).toBe('COMPLETED');
    expect(
      applyOperation(db, receipt('ack', id, 'late'), worker(stationIds[1]), () => 35).result.ok,
    ).toBe(false);
  });

  it('截止时改令仅替代已接单的岗位，其余岗位保持逾期并只看本岗记录', () => {
    const original = applyOperation(
      db,
      operation({ stationIds, text: '虚构入口准备', ackDeadline: 40 }),
      owner,
      () => 30,
    ).result.commandId!;
    applyOperation(db, receipt('ack', original, 'on-time'), worker(stationIds[0]), () => 39);
    const revise: Operation = {
      protocolVersion: 1,
      type: 'revise',
      activityId,
      requestId: 'at-deadline',
      payload: { commandId: original, reason: '入口调整', replacement: '虚构西门引导' },
    };
    const changed = applyOperation(db, revise, owner, () => 40);
    expect(changed.result.ok).toBe(true);
    expect(changed.events.filter((e) => e.type === 'command.expired')).toHaveLength(2);
    const active = snapshot(db, activityId, worker(stationIds[0]), []).tasks;
    expect(active.find((t) => t.id === original)?.state).toBe('CANCELLED');
    expect(active.find((t) => t.id === changed.result.commandId)?.state).toBe('PENDING');
    for (const station of stationIds.slice(1)) {
      const tasks = snapshot(db, activityId, worker(station), []).tasks;
      expect(tasks).toHaveLength(1);
      expect(tasks[0]).toMatchObject({
        id: original, state: 'EXPIRED', cancelReason: null, replacementText: null,
      });
      expect(applyOperation(db, receipt('ack', original, 'late'), worker(station), () => 41).result.code)
        .toBe('EXPIRED');
    }
    expect(applyOperation(db, revise, owner, () => 42)).toEqual({ result: changed.result, events: [] });
  });

  function count(table: string) {
    return db.one<{ n: number }>('SELECT count(*) AS n FROM ' + table)!.n;
  }

  it.each([
    { stationIds: [] },
    { stationIds: ['same', 'same'] },
    { stationIds: Array.from({ length: MAX_COMMAND_TARGETS + 1 }, (_, i) => 'station-' + i) },
    { stationIds: [''] },
    { stationIds: ['one'], stationId: 'one' },
    { memberIds: [] },
    { memberIds: ['same', 'same'] },
    { memberIds: ['one'], stationId: 'station' },
    { memberIds: Array.from({ length: MAX_COMMAND_TARGETS + 1 }, (_, i) => 'member-' + i) },
    {},
  ])('协议拒绝无效目标集合 %j', (targets) => {
    expect(() => operation({ ...targets, text: '请确认入口准备情况' })).toThrow();
    expect(count('commands')).toBe(0);
  });

  it('协议接受单岗位旧字段及上限内的目标集合', () => {
    expect(() => operation({ stationId: stationIds[0], text: '单岗演练' })).not.toThrow();
    expect(() =>
      operation({
        stationIds: Array.from({ length: MAX_COMMAND_TARGETS }, (_, i) => 'station-' + i),
        text: '多岗演练',
      }),
    ).not.toThrow();
  });

  it.each(['missing', 'other-activity'])('任一目标无效时不向其他有效目标发令：%s', (invalid) => {
    let invalidId = 'nonexistent-station';
    if (invalid === 'other-activity') {
      const other = createActivity(
        db,
        owner,
        { name: '虚构另一活动', kind: '', location: '', description: '', startsAt: null },
        21,
      );
      invalidId = createStation(db, owner, other.id, '其他活动岗', '', 22).station.id;
    }
    const before = snapshot(db, activityId, owner, []);
    const op = operation({ stationIds: [stationIds[0], invalidId], text: '不可部分发布' });
    const outcome = applyOperation(db, op, owner, () => 30);
    expect(outcome.result).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    expect(outcome.events).toEqual([]);
    expect(count('commands')).toBe(0);
    expect(count('command_targets')).toBe(0);
    const after = snapshot(db, activityId, owner, []);
    expect(after.events).toEqual(before.events);
    expect(after.throughSeq).toBe(before.throughSeq);
    // 已知业务拒绝也保存请求结果，重试不会重复处理或部分补发。
    expect(count('requests')).toBe(1);
    expect(applyOperation(db, op, owner, () => 40).result).toEqual(outcome.result);
  });

  it.each(['target', 'event'])('第二条 %s 写入失败时连同首条记录、事件和请求结果全部回滚', (failure) => {
    const before = snapshot(db, activityId, owner, []);
    if (failure === 'target') {
      db.connection.exec(`CREATE TEMP TRIGGER reject_second BEFORE INSERT ON command_targets
        WHEN (SELECT count(*) FROM command_targets)=1
        BEGIN SELECT RAISE(ABORT, 'test second target failure'); END;`);
    } else {
      db.connection.exec(`CREATE TEMP TRIGGER reject_second BEFORE INSERT ON events
        WHEN NEW.type='command.published' AND
          (SELECT count(*) FROM events WHERE type='command.published')=1
        BEGIN SELECT RAISE(ABORT, 'test second event failure'); END;`);
    }
    const op = operation({ stationIds: stationIds.slice(0, 2), text: '事务回滚演练' });
    expect(() => applyOperation(db, op, owner, () => 30)).toThrow('test second ' + failure + ' failure');
    for (const table of ['commands', 'command_targets', 'requests']) expect(count(table)).toBe(0);
    expect(snapshot(db, activityId, owner, [])).toEqual(before);
    db.connection.exec('DROP TRIGGER reject_second');
    const retry = applyOperation(db, op, owner, () => 40);
    expect(retry.result.ok).toBe(true);
    expect(retry.events.map((event) => event.seq)).toEqual([
      before.throughSeq + 1,
      before.throughSeq + 2,
    ]);
    expect(count('commands')).toBe(1);
    expect(count('command_targets')).toBe(2);
    expect(count('requests')).toBe(1);
  });

  it('重启后同编号、目标顺序重排和省略期限均重放原结果，目标或文字变化拒绝', () => {
    const op = operation({ stationIds: stationIds.slice(0, 2), text: '请确认入口准备情况' });
    const first = applyOperation(db, op, owner, () => 30);
    db.close();
    db = new Store(path);
    const reordered = operation({
      stationIds: stationIds.slice(0, 2).reverse(),
      text: '请确认入口准备情况',
      ackDeadline: null,
    });
    const retry = applyOperation(db, reordered, owner, () => 40);
    expect(retry.result).toEqual(first.result);
    expect(retry.events).toEqual([]);
    for (const payload of [
      { stationIds: [stationIds[0], stationIds[2]], text: '请确认入口准备情况' },
      { stationIds: stationIds.slice(0, 2), text: '请重新确认入口' },
      { stationIds: stationIds.slice(0, 2), text: '请确认入口准备情况', ackDeadline: 100 },
    ]) {
      expect(() => applyOperation(db, operation(payload), owner, () => 40)).toThrow(
        '请求编号已用于其他内容',
      );
    }
    expect(count('commands')).toBe(1);
    expect(count('command_targets')).toBe(2);
    expect(count('requests')).toBe(1);
    expect(count('events')).toBe(6); // 创建活动、三个岗位、两个目标的发布事件。
  });

  it.each([
    { targets: 1, explicitNull: false },
    { targets: 1, explicitNull: true },
    { targets: 2, explicitNull: false },
    { targets: 2, explicitNull: true },
  ])(
    '重放旧版本落盘的发布指纹（岗位数 $targets，显式 null=$explicitNull）',
    ({ targets, explicitNull }) => {
      const recipients = stationIds.slice(0, targets).sort();
      const payload = {
        ...(targets === 1 ? { stationId: recipients[0] } : { stationIds: recipients }),
        text: '旧请求演练',
        ...(explicitNull ? { ackDeadline: null } : {}),
      };
      const op = operation(payload);
      const first = applyOperation(db, op, owner, () => 30);
      const legacyFingerprint = createHash('sha256')
        .update(
          JSON.stringify(['publish', Object.entries(payload).sort(([a], [b]) => a.localeCompare(b))]),
        )
        .digest('hex');
      db.run('UPDATE requests SET fingerprint=? WHERE request_id=?', legacyFingerprint, op.requestId);
      db.close();
      db = new Store(path);
      const retry = applyOperation(
        db,
        operation({ stationIds: [...recipients].reverse(), text: '旧请求演练', ackDeadline: null }),
        owner,
        () => 40,
      );
      expect(retry.result).toEqual(first.result);
      expect(retry.events).toEqual([]);
      expect(count('commands')).toBe(1);
      expect(count('command_targets')).toBe(targets);
    },
  );

  it('同一指令各岗位独立确认与完成，不能替其他目标回执', () => {
    const published = applyOperation(
      db,
      operation({ stationIds: stationIds.slice(0, 2), text: '请确认入口准备情况' }),
      owner,
      () => 30,
    );
    const commandId = published.result.commandId!;
    expect(published.events).toHaveLength(2);
    expect(new Set(published.events.map((event) => event.payload.commandId))).toEqual(
      new Set([commandId]),
    );
    expect(new Set(published.events.map((event) => event.payload.stationId))).toEqual(
      new Set(stationIds.slice(0, 2)),
    );
    const target = worker(stationIds[0]);
    expect(applyOperation(db, receipt('ack', commandId, 'ack-1'), target, () => 40).result.ok).toBe(
      true,
    );
    expect(
      applyOperation(db, receipt('complete', commandId, 'complete-1'), target, () => 50).result.ok,
    ).toBe(true);
    expect(
      applyOperation(db, receipt('ack', commandId, 'outsider'), worker(stationIds[2]), () => 60).result,
    ).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    const tasks = snapshot(db, activityId, owner, []).tasks;
    expect(tasks).toHaveLength(2);
    expect(tasks.find((task) => task.stationId === stationIds[0])).toMatchObject({
      id: commandId,
      state: 'COMPLETED',
      acknowledgedAt: 40,
      completedAt: 50,
    });
    expect(tasks.find((task) => task.stationId === stationIds[1])).toMatchObject({
      id: commandId,
      state: 'PENDING',
      acknowledgedAt: null,
      completedAt: null,
    });
    expect(snapshot(db, activityId, worker(stationIds[1]), []).tasks).toHaveLength(1);
    expect(snapshot(db, activityId, worker(stationIds[2]), []).tasks).toEqual([]);
  });

  it('在截止时刻删除岗位先结算本站逾期，未来期限冻结，其他岗位独立结算', () => {
    const [archived, active] = stationIds;
    const due = applyOperation(
      db,
      operation({ stationIds: [archived, active], text: '虚构集合确认', ackDeadline: 100 }),
      owner,
      () => 30,
    ).result.commandId!;
    const later = applyOperation(
      db,
      operation({ stationId: archived, text: '虚构散场确认', ackDeadline: 200 }, 'later'),
      owner,
      () => 30,
    ).result.commandId!;
    const events = removeStation(db, owner, activityId, archived, 100);
    expect(events.map(({ type }) => type)).toEqual(['command.expired', 'station.removed']);
    expect(events[0].payload).toMatchObject({ stationId: archived, commandId: due });
    expect(removeStation(db, owner, activityId, archived, 101)).toEqual([]);
    const tasks = snapshot(db, activityId, owner, []).tasks;
    expect(tasks.find((t) => t.id === due && t.stationId === archived)?.state).toBe('EXPIRED');
    expect(tasks.find((t) => t.id === due && t.stationId === active)?.state).toBe('PENDING');
    expect(expirePending(db, 250, activityId).map((e) => e.payload.stationId)).toEqual([active]);
    expect(snapshot(db, activityId, owner, []).tasks.find((t) => t.id === later)?.state).toBe('PENDING');
  });

  it('共享接单期限下仅未确认目标过期，已确认目标仍可完成', () => {
    db.run(
      'INSERT INTO station_members(id,station_id,name,invited_at,has_joined) VALUES(?,?,?,?,1)',
      stationIds[1],
      stationIds[1],
      '虚构检录员',
      21,
    );
    const published = applyOperation(
      db,
      operation({ stationIds, text: '限时入口演练', ackDeadline: 100 }),
      owner,
      () => 30,
    );
    const commandId = published.result.commandId!;
    expect(
      applyOperation(db, receipt('ack', commandId, 'early'), worker(stationIds[0]), () => 99).result.ok,
    ).toBe(true);
    expect(
      applyOperation(db, receipt('ack', commandId, 'exact'), worker(stationIds[1]), () => 100).result,
    ).toMatchObject({ ok: false, code: 'EXPIRED' });
    expect(expirePending(db, 100, activityId).map((event) => event.payload.stationId)).toEqual([
      stationIds[2],
    ]);
    expect(expirePending(db, 101, activityId)).toEqual([]);
    const expired = snapshot(db, activityId, owner, []).tasks.find(
      (task) => task.stationId === stationIds[1],
    );
    expect(expired?.memberReceipts).toEqual([{ memberId: stationIds[1], acknowledgedAt: null }]);
    expect(
      applyOperation(db, receipt('complete', commandId, 'finish'), worker(stationIds[0]), () => 120)
        .result.ok,
    ).toBe(true);
    expect(
      snapshot(db, activityId, owner, [])
        .tasks.map((task) => task.state)
        .sort(),
    ).toEqual(['COMPLETED', 'EXPIRED', 'EXPIRED']);
    expect(count('commands')).toBe(1);
    expect(count('command_targets')).toBe(3);
  });
});

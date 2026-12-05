import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as pathJoin } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Operation, Session } from '@stagelink/contracts';
import { applyOperation } from '../../apps/server/src/domain/commands.js';
import { createActivity, createStation, snapshot } from '../../apps/server/src/modules/activities.js';
import { digest, join, resolveSession } from '../../apps/server/src/modules/auth.js';
import {
  createInvitations,
  renewInvitation,
  replaceMember,
  withdrawInvitation,
} from '../../apps/server/src/modules/staff.js';
import { migrations } from '../../apps/server/src/persistence/schema.js';
import { Store } from '../../apps/server/src/persistence/store.js';

// 所有活动、人员姓名、账号和邀请码均为虚构测试数据。
describe('人员邀请、成员会话与旧库迁移', () => {
  let directory: string;
  let db: Store;
  let activityId: string;
  let stationId: string;
  const owner: Session = { role: 'manager', actorId: 'owner', activityId: null, stationId: null };

  beforeEach(() => {
    directory = mkdtempSync(pathJoin(tmpdir(), 'stagelink-staff-'));
    db = new Store(pathJoin(directory, 'staff.sqlite'));
    db.run('INSERT INTO users VALUES(?,?,?)', owner.actorId, '虚构负责人', 'unused-in-domain-test');
    activityId = createActivity(
      db,
      owner,
      { name: '虚构人员演练', kind: '', location: '', startsAt: null, description: '' },
      10,
    ).id;
    stationId = createStation(db, owner, activityId, '虚构签到岗', '', 20).station.id;
  });

  afterEach(() => {
    if (db.connection.open) db.close();
    rmSync(directory, { recursive: true, force: true });
  });

  function count(table: string) {
    return db.one<{ n: number }>('SELECT count(*) AS n FROM ' + table)!.n;
  }

  function member(memberId: string) {
    return db.one<{ id: string; name: string; invitedAt: number; arrivedAt: number | null }>(
      'SELECT id,name,invited_at AS invitedAt,arrived_at AS arrivedAt FROM station_members WHERE id=?',
      memberId,
    );
  }

  it('v1 升级保留旧 Cookie、操作者请求键、业务行和未使用邀请码，不猜测到岗时间', () => {
    const path = pathJoin(directory, 'legacy.sqlite');
    const old = new Database(path);
    const ready: Operation = {
      protocolVersion: 1,
      type: 'ready',
      requestId: 'legacy-ready',
      activityId: 'activity-a',
      payload: { readiness: 'READY' },
    };
    const fingerprint = createHash('sha256')
      .update(
        JSON.stringify([
          ready.type,
          Object.entries(ready.payload).sort(([a], [b]) => a.localeCompare(b)),
        ]),
      )
      .digest('hex');
    old.exec(migrations[0]);
    old.pragma('user_version = 1');
    old.prepare('INSERT INTO users VALUES(?,?,?)').run('owner', '虚构旧负责人', 'unused');
    old
      .prepare('INSERT INTO activities VALUES(?,?,?,?,?,?,?,?)')
      .run('activity-a', 'owner', '虚构旧活动', '', '', '', '', 7);
    old
      .prepare("INSERT INTO stations VALUES(?,?,?,'','READY','')")
      .run('station-a', 'activity-a', '旧签到岗');
    old
      .prepare('INSERT INTO sessions VALUES(?,?,NULL,?)')
      .run(digest('old-owner-cookie'), 'owner', 9000);
    old
      .prepare('INSERT INTO sessions VALUES(?,NULL,?,?)')
      .run(digest('old-station-cookie'), 'station-a', 8000);
    old
      .prepare('INSERT INTO invites VALUES(?,?,?)')
      .run(digest('old-unclaimed-invite'), 'station-a', 7000);
    old
      .prepare('INSERT INTO commands VALUES(?,?,?,?,?)')
      .run('old-command', 'activity-a', '虚构旧指令', null, 100);
    old
      .prepare("INSERT INTO command_targets VALUES(?,?,?,'ACKNOWLEDGED',101,NULL)")
      .run('activity-a', 'old-command', 'station-a');
    old
      .prepare('INSERT INTO events VALUES(?,?,?,?,?,?,?)')
      .run(
        'old-event',
        'activity-a',
        7,
        'station-a',
        'station.readiness',
        99,
        JSON.stringify({ stationId: 'station-a', summary: '旧记录' }),
      );
    old
      .prepare('INSERT INTO requests VALUES(?,?,?,?,?)')
      .run(
        'activity-a',
        'station/station-a',
        ready.requestId,
        fingerprint,
        JSON.stringify({ ok: true }),
      );
    const extraColumns: Record<string, string> = {
      command_targets: ", '' AS issue_note,0 AS tracks_members,NULL AS issue_reported_by,NULL AS issue_reported_at",
      stations: ', NULL AS removed_at,NULL AS issue_reported_by,NULL AS issue_reported_at',
    };
    const preserved = Object.fromEntries(
      ['users', 'activities', 'stations', 'commands', 'command_targets', 'events', 'requests'].map(
        (table) => [
          table,
          old.prepare('SELECT *' + (extraColumns[table] ?? '') + ' FROM ' + table).all(),
        ],
      ),
    );
    old.close();
    let migrated = new Store(path);
    try {
      expect(migrated.connection.pragma('user_version', { simple: true })).toBe(migrations.length);
      for (const [table, rows] of Object.entries(preserved)) {
        expect(migrated.all('SELECT * FROM ' + table)).toEqual(rows);
      }
      expect(snapshot(migrated, 'activity-a', owner, []).tasks).toMatchObject([
        { id: 'old-command', state: 'ACKNOWLEDGED', acknowledgedAt: 101, memberReceipts: null },
      ]);
      expect(resolveSession(migrated, digest('old-owner-cookie'), 1000)).toEqual({
        ...owner,
        username: '虚构旧负责人',
      });
      const oldSession = resolveSession(migrated, digest('old-station-cookie'), 1000);
      expect(oldSession).toEqual({
        role: 'station',
        actorId: 'station-a',
        activityId: 'activity-a',
        stationId: 'station-a',
      });
      expect(applyOperation(migrated, ready, oldSession, () => 1000)).toEqual({
        result: { ok: true },
        events: [],
      });
      expect(
        migrated.one('SELECT name,invited_at,arrived_at FROM station_members WHERE id=?', 'station-a'),
      ).toEqual({ name: '原岗位人员', invited_at: 0, arrived_at: null });
      const pending = migrated.one<{ member_id: string; token_hash: string; expires_at: number }>(
        'SELECT member_id,token_hash,expires_at FROM invites',
      )!;
      expect(pending.member_id).not.toBe('station-a');
      expect(pending).toMatchObject({ token_hash: digest('old-unclaimed-invite'), expires_at: 7000 });
      const joined = join(migrated, 'old-unclaimed-invite', 1000, 5000, '虚构小林');
      expect(resolveSession(migrated, digest(joined.secret), 1001).actorId).toBe(pending.member_id);
      expect(resolveSession(migrated, digest('old-station-cookie'), 1001)).toEqual(oldSession);
      expect(migrated.all('SELECT arrived_at FROM station_members')).toEqual([
        { arrived_at: null },
        { arrived_at: null },
      ]);
      expect(migrated.connection.pragma('foreign_key_check')).toEqual([]);
      migrated.close();
      migrated = new Store(path);
      expect(migrated.one('SELECT count(*) AS n FROM station_members')).toEqual({ n: 2 });
      expect(resolveSession(migrated, digest('old-station-cookie'), 1001)).toEqual(oldSession);
    } finally {
      migrated.close();
    }
  });

  it.each([0, 101, 1.5])('拒绝无效批量人数 %s，成员和邀请均不增加', (amount) => {
    expect(() => createInvitations(db, activityId, stationId, amount, 30, 1000)).toThrow();
    expect(count('station_members')).toBe(0);
    expect(count('invites')).toBe(0);
    expect(count('events')).toBe(2);
  });

  it('批量上限 100 每人一份邀请，成员、token 和发布事件同事务生成', () => {
    const result = createInvitations(db, activityId, stationId, 100, 30, 1000);
    expect(result.invitations).toHaveLength(100);
    expect(new Set(result.invitations.map((invite) => invite.memberId)).size).toBe(100);
    expect(new Set(result.invitations.map((invite) => invite.token)).size).toBe(100);
    expect(result.events.map((event) => event.type)).toEqual(['staff.invited']);
    expect(count('station_members')).toBe(100);
    expect(count('invites')).toBe(100);
    expect(db.all('SELECT DISTINCT invited_at,arrived_at FROM station_members')).toEqual([
      { invited_at: 30, arrived_at: null },
    ]);
  });

  it.each(['invite', 'event'])('批量创建中 %s 写入失败时回滚所有成员、邀请码和活动水位', (failure) => {
    if (failure === 'invite') {
      db.connection.exec(`CREATE TEMP TRIGGER reject_staff BEFORE INSERT ON invites
        WHEN (SELECT count(*) FROM invites)=1 BEGIN SELECT RAISE(ABORT,'test batch failure'); END;`);
    } else {
      db.connection.exec(`CREATE TEMP TRIGGER reject_staff BEFORE INSERT ON events
        WHEN NEW.type='staff.invited' BEGIN SELECT RAISE(ABORT,'test batch failure'); END;`);
    }
    expect(() => createInvitations(db, activityId, stationId, 3, 30, 1000)).toThrow(
      'test batch failure',
    );
    expect(count('station_members')).toBe(0);
    expect(count('invites')).toBe(0);
    expect(count('events')).toBe(2);
    expect(db.one('SELECT seq FROM activities WHERE id=?', activityId)).toEqual({ seq: 2 });
    db.connection.exec('DROP TRIGGER reject_staff');
    expect(createInvitations(db, activityId, stationId, 3, 30, 1000).invitations).toHaveLength(3);
  });

  it('同岗多人兑换后并存且加入不等于到岗，一份邀请码只能兑换一次', () => {
    const [first, second] = createInvitations(db, activityId, stationId, 2, 30, 1000).invitations;
    const a = join(db, first.token, 40, 1000, ' 虚构小林 ');
    const b = join(db, second.token, 41, 1000, '虚构小陈');
    expect(a.event.type).toBe('staff.joined');
    expect(b.event.type).toBe('staff.joined');
    expect(resolveSession(db, digest(a.secret), 42)).toMatchObject({
      actorId: first.memberId,
      stationId,
    });
    expect(resolveSession(db, digest(b.secret), 42)).toMatchObject({
      actorId: second.memberId,
      stationId,
    });
    expect(first.memberId).not.toBe(second.memberId);
    expect(member(first.memberId)).toMatchObject({ name: '虚构小林', invitedAt: 30, arrivedAt: null });
    expect(member(second.memberId)?.arrivedAt).toBeNull();
    expect(() => join(db, first.token, 43, 1000, '重复兑换')).toThrow('链接已失效或已使用');
    expect(count('station_members')).toBe(2);
    expect(count('sessions')).toBe(2);
  });

  it('到岗请求按成员去重：同编号可分别到岗，同成员换编号也只计一次', () => {
    const people = createInvitations(db, activityId, stationId, 2, 30, 1000).invitations;
    const sessions = people.map((invite, index) =>
      resolveSession(db, digest(join(db, invite.token, 40, 1000, '虚构人员' + index).secret), 40),
    );
    const arrive: Operation = {
      protocolVersion: 1,
      type: 'arrive',
      requestId: 'shared-id',
      activityId,
      payload: {},
    };
    expect(applyOperation(db, arrive, sessions[0], () => 50).events.map((event) => event.type)).toEqual([
      'staff.arrived',
    ]);
    expect(applyOperation(db, arrive, sessions[0], () => 60).events).toEqual([]);
    expect(
      applyOperation(db, { ...arrive, requestId: 'another-id' }, sessions[0], () => 70).events,
    ).toEqual([]);
    expect(member(people[0].memberId)?.arrivedAt).toBe(50);
    expect(member(people[1].memberId)?.arrivedAt).toBeNull();
    expect(applyOperation(db, arrive, sessions[1], () => 80).events.map((event) => event.type)).toEqual([
      'staff.arrived',
    ]);
    expect(member(people[1].memberId)?.arrivedAt).toBe(80);
    expect(db.one("SELECT count(*) AS n FROM events WHERE type='staff.arrived'")).toEqual({ n: 2 });
    expect(count('station_members')).toBe(2);
    expect(count('requests')).toBe(3);
  });

  it('到岗事件写失败时回滚到岗时间、请求结果及活动水位，原请求可完整重试', () => {
    const person = createInvitations(db, activityId, stationId, 1, 30, 1000).invitations[0];
    const session = resolveSession(db, digest(join(db, person.token, 40, 1000).secret), 40);
    const arrive: Operation = {
      protocolVersion: 1,
      type: 'arrive',
      requestId: 'arrive-1',
      activityId,
      payload: {},
    };
    const before = db.one('SELECT seq FROM activities WHERE id=?', activityId);
    db.connection.exec(`CREATE TEMP TRIGGER reject_arrival BEFORE INSERT ON events
      WHEN NEW.type='staff.arrived' BEGIN SELECT RAISE(ABORT,'test arrival failure'); END;`);
    expect(() => applyOperation(db, arrive, session, () => 50)).toThrow('test arrival failure');
    expect(member(person.memberId)?.arrivedAt).toBeNull();
    expect(count('requests')).toBe(0);
    expect(db.one('SELECT seq FROM activities WHERE id=?', activityId)).toEqual(before);
    db.connection.exec('DROP TRIGGER reject_arrival');
    expect(applyOperation(db, arrive, session, () => 60).result).toEqual({ ok: true });
    expect(member(person.memberId)?.arrivedAt).toBe(60);
    expect(count('requests')).toBe(1);
  });

  it('个人准备保留同岗问题，显式上报岗位已准备与本人到岗一起提交', () => {
    const [a, b] = createInvitations(db, activityId, stationId, 2, 30, 1000).invitations.map((invite, index) =>
      resolveSession(db, digest(join(db, invite.token, 40, 1000, index === 0 ? '虚构小林' : '虚构小陈').secret), 40),
    );
    const ready: Extract<Operation, { type: 'ready' }> = {
      protocolVersion: 1,
      type: 'ready',
      requestId: 'ready',
      activityId,
      payload: { readiness: 'READY' },
    };
    const issue: typeof ready = {
      ...ready,
      requestId: 'issue',
      payload: { readiness: 'ISSUE', note: '缺少桌椅' },
    };
    expect(applyOperation(db, issue, a, () => 45).result.ok).toBe(true);
    const currentStation = () => snapshot(db, activityId, owner, []).stations[0];
    expect(currentStation()).toMatchObject({ issueReportedBy: '虚构小林', issueReportedAt: 45 });
    expect(applyOperation(db, issue, b, () => 46).events).toEqual([]);
    expect(currentStation()).toMatchObject({ issueReportedBy: '虚构小林', issueReportedAt: 45 });
    expect(member(a.actorId)?.arrivedAt).toBeNull();

    const arrive: Operation = { ...ready, type: 'arrive', requestId: 'arrive', payload: {} };
    expect(applyOperation(db, arrive, b, () => 48).result.ok).toBe(true);
    const stationState = () => db.one('SELECT readiness,note FROM stations WHERE id=?', stationId);
    expect(stationState()).toEqual({ readiness: 'ISSUE', note: '缺少桌椅' });
    expect(member(b.actorId)?.arrivedAt).toBe(48);

    db.connection.exec(`CREATE TEMP TRIGGER reject_ready BEFORE INSERT ON events
      WHEN NEW.type='station.readiness' BEGIN SELECT RAISE(ABORT,'test readiness failure'); END;`);
    expect(() => applyOperation(db, ready, a, () => 50)).toThrow('test readiness failure');
    expect(member(a.actorId)?.arrivedAt).toBeNull();
    expect(stationState()).toEqual({ readiness: 'ISSUE', note: '缺少桌椅' });
    db.connection.exec('DROP TRIGGER reject_ready');

    expect(applyOperation(db, ready, a, () => 60).result.ok).toBe(true);
    expect(stationState()).toEqual({ readiness: 'READY', note: '' });
    expect(currentStation()).toMatchObject({ issueReportedBy: null, issueReportedAt: null });
    const laterIssue = { ...issue, requestId: 'issue-again' };
    expect(applyOperation(db, laterIssue, b, () => 70).result.ok).toBe(true);
    expect(currentStation()).toMatchObject({ issueReportedBy: '虚构小陈', issueReportedAt: 70 });
    expect(member(a.actorId)?.arrivedAt).toBe(60);
    expect(member(b.actorId)?.arrivedAt).toBe(48);
    expect(db.one("SELECT count(*) AS n FROM events WHERE type='staff.arrived'")).toEqual({ n: 2 });
  });

  it('补发不增加人数或清除到岗，兑换时仅替换同一成员的会话', () => {
    const [first, second] = createInvitations(db, activityId, stationId, 2, 30, 1000).invitations;
    const a = join(db, first.token, 40, 1000, '虚构小林');
    const b = join(db, second.token, 41, 1000, '虚构小陈');
    db.run('UPDATE station_members SET arrived_at=? WHERE id=?', 45, first.memberId);
    const pending = renewInvitation(db, activityId, stationId, first.memberId, 50, 2000);
    const renewed = renewInvitation(db, activityId, stationId, first.memberId, 51, 3000);
    expect(renewed.events.map((event) => event.type)).toEqual(['staff.invitation_renewed']);
    expect(member(first.memberId)).toMatchObject({ invitedAt: 30, arrivedAt: 45 });
    expect(resolveSession(db, digest(a.secret), 52).actorId).toBe(first.memberId);
    expect(() => join(db, pending.invitation.token, 52, 1000)).toThrow('链接已失效或已使用');
    const replacement = join(db, renewed.invitation.token, 53, 1000);
    expect(() => resolveSession(db, digest(a.secret), 54)).toThrow('会话已失效');
    expect(resolveSession(db, digest(replacement.secret), 54).actorId).toBe(first.memberId);
    expect(resolveSession(db, digest(b.secret), 54).actorId).toBe(second.memberId);
    expect(member(first.memberId)).toMatchObject({ name: '虚构小林', invitedAt: 30, arrivedAt: 45 });
    expect(count('station_members')).toBe(2);
    expect(count('sessions')).toBe(2);
  });

  it('旧库升级可撤回未用的过期邀请，保留沿用默认姓名、已退出并获补发的成员', () => {
    const file = pathJoin(directory, 'withdraw-v3.sqlite');
    const old = new Database(file);
    try {
      for (const migration of migrations.slice(0, 3)) old.exec(migration);
      old.pragma('user_version = 3');
      old.exec(`
        INSERT INTO users VALUES('owner','虚构负责人','fixture');
        INSERT INTO activities VALUES('event','owner','虚构比赛','','','','',1);
        INSERT INTO stations VALUES('desk','event','虚构检录岗','','READY','');
        INSERT INTO station_members VALUES('first','desk','待加入人员 1',10,NULL),
          ('second','desk','待加入人员 2',10,NULL);
        INSERT INTO invites VALUES('reissued','desk','first',90),('never-used','desk','second',90);
        INSERT INTO events VALUES('entry','event',1,'desk','staff.joined',20,
          '{"stationId":"desk","summary":"待加入人员 1 已加入岗位"}');
      `);
    } finally {
      old.close();
    }
    const upgraded = new Store(file);
    try {
      const versions = upgraded.all<{ public_version: string }>('SELECT public_version FROM invites');
      expect(versions).toHaveLength(2);
      expect(versions.every((row) => /^[0-9a-f]{32}$/.test(row.public_version))).toBe(true);
      expect(new Set(versions.map((row) => row.public_version)).size).toBe(2);
      expect(() => withdrawInvitation(upgraded, 'event', 'desk', 'first', 100)).toThrow('已加入岗位');
      expect(withdrawInvitation(upgraded, 'event', 'desk', 'second', 100).events).toHaveLength(1);
      expect(upgraded.all('SELECT id FROM station_members')).toEqual([{ id: 'first' }]);
      expect(upgraded.all('SELECT token_hash FROM invites')).toEqual([{ token_hash: 'reissued' }]);
    } finally {
      upgraded.close();
    }
  });

  it('升级已有个人回执的 v6 库后，旧成员继续在册，换人后仍保留原回执', () => {
    const file = pathJoin(directory, 'handover-v6.sqlite');
    const old = new Database(file);
    try {
      for (const migration of migrations.slice(0, 6)) old.exec(migration);
      old.pragma('user_version = 6');
      old.exec(`
        INSERT INTO users VALUES('owner','虚构负责人','fixture');
        INSERT INTO activities VALUES('event','owner','虚构交接','','','','',0);
        INSERT INTO stations VALUES('desk','event','虚构签到岗','','READY','');
        INSERT INTO station_members VALUES('first','desk','虚构小林',10,20,1);
        INSERT INTO commands VALUES('task','event','虚构清点任务',NULL,30);
        INSERT INTO command_targets(activity_id,command_id,station_id,status,acknowledged_at,tracks_members)
          VALUES('event','task','desk','ACKNOWLEDGED',40,1);
        INSERT INTO command_member_receipts VALUES('task','desk','first',40);
      `);
    } finally {
      old.close();
    }
    const upgraded = new Store(file);
    try {
      const view = () => snapshot(upgraded, 'event', owner, []);
      expect(view().attendance).toEqual([{ stationId: 'desk', invitedCount: 1, arrivedCount: 1 }]);
      expect(view().tasks[0].memberReceipts).toEqual([{ memberId: 'first', acknowledgedAt: 40 }]);
      replaceMember(upgraded, 'event', 'desk', 'first', 50, 1000);
      expect(view().tasks[0].memberReceipts).toEqual([
        { memberId: 'first', acknowledgedAt: 40, memberName: '虚构小林', replaced: true },
      ]);
      expect(view().attendance).toEqual([{ stationId: 'desk', invitedCount: 1, arrivedCount: 0 }]);
    } finally {
      upgraded.close();
    }
  });

  it('撤回未使用名额与记录一起提交，重复撤回和再次增员不会覆盖其他名额', () => {
    const [first, second, third] = createInvitations(db, activityId, stationId, 3, 30, 90).invitations;
    const remove = () => withdrawInvitation(db, activityId, stationId, second.memberId, 100);
    db.connection.exec(`CREATE TEMP TRIGGER reject_withdraw BEFORE INSERT ON events
      WHEN NEW.type='staff.invitation_withdrawn' BEGIN SELECT RAISE(ABORT,'test withdraw failure'); END;`);
    expect(remove).toThrow('test withdraw failure');
    expect(count('station_members')).toBe(3);
    expect(count('invites')).toBe(3);
    db.connection.exec('DROP TRIGGER reject_withdraw');
    expect(remove().events.map((event) => event.type)).toEqual(['staff.invitation_withdrawn']);
    expect(remove().events).toEqual([]);
    const added = createInvitations(db, activityId, stationId, 1, 101, 200).invitations[0];
    expect(new Set([first.name, third.name, added.name]).size).toBe(3);
    join(db, added.token, 105, 10);
    const renewed = renewInvitation(db, activityId, stationId, added.memberId, 110, 200).invitation;
    db.run('DELETE FROM sessions WHERE member_id=?', added.memberId);
    expect(() => withdrawInvitation(db, activityId, stationId, added.memberId, 120)).toThrow(
      '已加入岗位',
    );
    expect(join(db, renewed.token, 125, 20).event.type).toBe('staff.joined');
  });

  it('本人换设备时，加入事件写入失败会回滚邀请码消费和会话替换', () => {
    const first = createInvitations(db, activityId, stationId, 1, 30, 1000).invitations[0];
    const original = join(db, first.token, 40, 1000, '虚构原姓名');
    const renewed = renewInvitation(db, activityId, stationId, first.memberId, 50, 1000).invitation;
    const before = db.one('SELECT seq FROM activities WHERE id=?', activityId);
    db.connection.exec(`CREATE TEMP TRIGGER reject_join BEFORE INSERT ON events
      WHEN NEW.type='staff.joined' BEGIN SELECT RAISE(ABORT,'test join failure'); END;`);
    expect(() => join(db, renewed.token, 60, 1000, '虚构原姓名')).toThrow('test join failure');
    expect(member(first.memberId)?.name).toBe('虚构原姓名');
    expect(resolveSession(db, digest(original.secret), 61).actorId).toBe(first.memberId);
    expect(db.one('SELECT token_hash FROM invites WHERE member_id=?', first.memberId)).toEqual({
      token_hash: digest(renewed.token),
    });
    expect(db.one('SELECT seq FROM activities WHERE id=?', activityId)).toEqual(before);
    db.connection.exec('DROP TRIGGER reject_join');
    expect(join(db, renewed.token, 62, 1000, '虚构原姓名').event.type).toBe('staff.joined');
  });

  it('换人事件写失败时保留原会话、名额和补发邀请，重试成功后可查原到岗记录', () => {
    const [first] = createInvitations(db, activityId, stationId, 1, 30, 1000).invitations;
    const original = join(db, first.token, 40, 1000, '虚构原成员');
    const session = resolveSession(db, digest(original.secret), 45);
    const arrival: Operation = {
      protocolVersion: 1, type: 'arrive', requestId: 'arrive', activityId, payload: {},
    };
    expect(applyOperation(db, arrival, session, () => 46).result.ok).toBe(true);
    const renewed = renewInvitation(db, activityId, stationId, first.memberId, 50, 1000).invitation;
    const before = snapshot(db, activityId, owner, []);
    const replace = () => replaceMember(db, activityId, stationId, first.memberId, 60, 1000);
    db.connection.exec(`CREATE TEMP TRIGGER reject_handover BEFORE INSERT ON events
      WHEN NEW.type='staff.replaced' BEGIN SELECT RAISE(ABORT,'test handover failure'); END;`);
    expect(replace).toThrow('test handover failure');
    expect(snapshot(db, activityId, owner, [])).toEqual(before);
    expect(count('station_members')).toBe(1);
    expect(resolveSession(db, digest(original.secret), 61)).toEqual(session);
    expect(db.one('SELECT token_hash FROM invites WHERE member_id=?', first.memberId)).toEqual({
      token_hash: digest(renewed.token),
    });
    db.connection.exec('DROP TRIGGER reject_handover');
    const successor = replace();
    expect(successor.events.map((event) => event.type)).toEqual(['staff.replaced']);
    expect(member(first.memberId)).toMatchObject({ name: '虚构原成员', arrivedAt: 46 });
    expect(member(successor.invitation.memberId)?.arrivedAt).toBeNull();
    expect(db.connection.pragma('foreign_key_check')).toEqual([]);
  });

  it('SQLite 复合外键和成员唯一会话防止邀请、Cookie 串岗', () => {
    const first = createInvitations(db, activityId, stationId, 1, 30, 1000).invitations[0];
    const other = createStation(db, owner, activityId, '虚构引导岗', '', 20).station;
    expect(() =>
      db.run('UPDATE invites SET station_id=? WHERE member_id=?', other.id, first.memberId),
    ).toThrow(/FOREIGN KEY/);
    expect(() =>
      db.run(
        'INSERT INTO sessions(token_hash,user_id,station_id,member_id,expires_at) VALUES(?,NULL,?,?,?)',
        'forged-cookie',
        other.id,
        first.memberId,
        1000,
      ),
    ).toThrow(/FOREIGN KEY/);
    join(db, first.token, 40, 1000);
    expect(() =>
      db.run(
        'INSERT INTO sessions(token_hash,user_id,station_id,member_id,expires_at) VALUES(?,NULL,?,?,?)',
        'duplicate-cookie',
        stationId,
        first.memberId,
        1000,
      ),
    ).toThrow(/UNIQUE/);
    expect(() =>
      db.run('INSERT INTO sessions(token_hash,user_id,station_id,member_id,expires_at) VALUES(?,NULL,?,NULL,?)', 'missing-member', stationId, 1000),
    ).toThrow(/CHECK/);
  });

  it('跨岗位和跨活动成员不能补发；到期邀请码不会被消费', () => {
    const first = createInvitations(db, activityId, stationId, 1, 30, 100).invitations[0];
    const other = createStation(db, owner, activityId, '虚构引导岗', '', 20).station;
    const elsewhere = createActivity(
      db,
      owner,
      { name: '虚构另一活动', kind: '', location: '', startsAt: null, description: '' },
      20,
    );
    expect(() => renewInvitation(db, activityId, other.id, first.memberId, 40, 200)).toThrow(
      '当前身份不能执行此操作',
    );
    expect(() => createInvitations(db, elsewhere.id, stationId, 1, 40, 200)).toThrow(
      '当前身份不能执行此操作',
    );
    expect(() => join(db, first.token, 100, 1000)).toThrow('链接已失效或已使用');
    expect(count('station_members')).toBe(1);
    expect(count('invites')).toBe(1);
    expect(count('sessions')).toBe(0);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { Peer } from '../fixtures/peer.js';
import { startService, type TestService } from '../fixtures/service.js';

it('私有试用的负责人注册受注册码和频率限制，失败后原账号仍可登录', async () => {
  const registrationCode = '虚构小组注册码';
  const service = await startService({ managerRegistrationCode: registrationCode });
  try {
    const account = { username: '虚构比赛负责人', password: service.password };
    for (const code of [undefined, '无效', 'a', 'b', 'c']) {
      const response = await service.http('/api/register', { ...account, registrationCode: code });
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ code: 'REGISTRATION_CODE_REQUIRED' });
      expect(response.headers.has('set-cookie')).toBe(false);
    }
    const valid = { ...account, registrationCode };
    expect((await service.http('/api/register', valid)).status).toBe(429);
    const login = await service.http('/api/login', {
      username: service.username,
      password: service.password,
    });
    expect(login.status).toBe(200);
    service.at(service.now() + 60_000);
    const created = await service.http('/api/register', valid);
    expect(created.status).toBe(201);
    expect(await created.json()).toMatchObject({ role: 'manager', username: account.username });
  } finally {
    await service.close();
  }
});

describe('真实 SQLite 与 WebSocket 的活动协同', () => {
  let service: TestService;
  let peers: Peer[];
  beforeEach(async () => {
    service = await startService();
    peers = [];
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all(peers.map((peer) => peer.close()));
    await service.close();
  });

  async function open(activityId: string, cookie: string) {
    const peer = await Peer.connect(service, activityId, cookie);
    peers.push(peer);
    return peer;
  }

  async function room() {
    const activity = await service.activity('校园讲座', '讲座');
    const station = await service.station(activity.id, '签到');
    const cookie = await station.join();
    return {
      activity,
      station,
      cookie,
      owner: await open(activity.id, service.owner),
      worker: await open(activity.id, cookie),
    };
  }

  it('两次独立发令可同文；重发幂等、同键异文拒绝，人工回执只能向前', async () => {
    const { station, owner, worker } = await room();
    const payload = { stationId: station.id, text: '核对到场人数' };
    const initial = (await owner.snapshot()).events.length;
    const publish = owner.message('publish', payload);
    const first = await owner.submit(publish);
    const retry = await owner.submit(publish);
    expect(first).toMatchObject({ ok: true, commandId: expect.any(String) });
    expect(retry).toEqual(first);
    const changed = await owner.submit({ ...publish, payload: { ...payload, text: '核对名单' } });
    expect(changed.ok).toBe(false);
    const independent = await owner.submit(owner.message('publish', payload));
    expect(independent.ok).toBe(true);
    expect(independent.commandId).not.toBe(first.commandId);
    const target = { commandId: first.commandId };
    expect((await worker.submit(worker.message('complete', target))).ok).toBe(false);
    const ack = worker.message('ack', target);
    expect((await worker.submit(ack)).ok).toBe(true);
    expect((await worker.submit(ack)).ok).toBe(true);
    await worker.submit(worker.message('ack', target));
    const finish = worker.message('complete', target);
    expect((await worker.submit(finish)).ok).toBe(true);
    expect((await worker.submit(finish)).ok).toBe(true);
    await worker.submit(worker.message('complete', target));
    await worker.submit(worker.message('ack', target));
    const snapshot = await owner.snapshot();
    expect(snapshot.tasks).toHaveLength(2);
    expect(snapshot.tasks.find((task) => task.id === first.commandId)?.state).toBe('COMPLETED');
    expect(snapshot.tasks.find((task) => task.id === independent.commandId)?.state).toBe('PENDING');
    expect(snapshot.events.length - initial).toBe(4);
    expect(new Set(snapshot.events.map((event) => event.seq)).size).toBe(snapshot.events.length);
  });

  it('截止前可确认，等于或晚于期限的指令过期；接单后可越过期限完成', async () => {
    const { owner, worker, station, activity, cookie } = await room();
    const deadline = service.now() + 10_000;
    async function publish() {
      const result = await owner.submit(
        owner.message('publish', { stationId: station.id, text: '核验签到表', ackDeadline: deadline }),
      );
      expect(result.ok).toBe(true);
      return result.commandId;
    }
    const early = await publish();
    const exact = await publish();
    const late = await publish();
    service.at(deadline - 1);
    expect((await worker.submit(worker.message('ack', { commandId: early }))).ok).toBe(true);
    service.at(deadline);
    expect((await worker.submit(worker.message('ack', { commandId: exact }))).ok).toBe(false);
    service.at(deadline + 1);
    expect((await worker.submit(worker.message('ack', { commandId: late }))).ok).toBe(false);
    expect((await worker.submit(worker.message('complete', { commandId: early }))).ok).toBe(true);
    await worker.close();
    const restored = await open(activity.id, cookie);
    const snapshot = await restored.snapshot();
    expect(snapshot.tasks.map((task) => task.state).sort()).toEqual(['COMPLETED', 'EXPIRED', 'EXPIRED']);
    expect((await restored.submit(restored.message('ack', { commandId: late }))).ok).toBe(false);
  });

  it('虚构讲座群发只创建一条指令；换序重试复用指令，各岗的接单期限独立处理', async () => {
    const { owner, worker, activity, station } = await room();
    const second = await service.station(activity.id, '会场');
    const other = await service.station(activity.id, '引导');
    const hall = await open(activity.id, await second.join());
    const guide = await open(activity.id, await other.join());
    const deadline = service.now() + 1000;
    const payload = { stationIds: [station.id, second.id], text: '核对各岗物资', ackDeadline: deadline };
    const publish = owner.message('publish', payload);
    const first = await owner.submit(publish);
    expect(first).toMatchObject({ ok: true, commandId: expect.any(String) });
    expect(
      await owner.submit({ ...publish, payload: { ...payload, stationIds: [second.id, station.id] } }),
    ).toEqual(first);
    expect(
      await owner.submit({ ...publish, payload: { ...payload, stationIds: [other.id] } }),
    ).toMatchObject({ ok: false, code: 'IDEMPOTENCY_CONFLICT' });
    const target = { commandId: first.commandId };
    const dispatched = await owner.snapshot();
    expect(dispatched.tasks.map((t) => [t.id, t.stationId]).sort()).toEqual(
      [
        [first.commandId, station.id],
        [first.commandId, second.id],
      ].sort(),
    );
    expect(dispatched.events.filter((e) => e.type === 'command.published')).toHaveLength(2);
    expect((await guide.snapshot()).tasks).toHaveLength(0);
    expect(JSON.stringify(guide.frames)).not.toContain(first.commandId);
    expect((await guide.submit(guide.message('ack', target))).ok).toBe(false);
    expect((await worker.submit(worker.message('ack', target))).ok).toBe(true);
    service.at(deadline);
    expect(await hall.submit(hall.message('ack', target))).toMatchObject({ ok: false, code: 'EXPIRED' });
    expect((await worker.submit(worker.message('complete', target))).ok).toBe(true);
    expect((await worker.snapshot()).tasks).toMatchObject([
      { id: first.commandId, stationId: station.id, state: 'COMPLETED' },
    ]);
    expect((await hall.snapshot()).tasks).toMatchObject([
      { id: first.commandId, stationId: second.id, state: 'EXPIRED' },
    ]);
  });

  it('虚构现场岗位可求助、重试及恢复，中途故障不影响另一岗位的进度', async () => {
    const { owner, worker, activity, station } = await room();
    const other = await service.station(activity.id, '器材');
    const colleague = await open(activity.id, await other.join());
    const publication = await owner.submit(
      owner.message('publish', {
        stationIds: [station.id, other.id],
        text: '清点签到物资',
      }),
    );
    expect(publication.ok).toBe(true);
    const target = { commandId: publication.commandId };
    const note = '签到表缺一份';
    const problem = { ...target, note };
    const reporter = (await worker.snapshot()).staff[0].name;
    expect((await worker.submit(worker.message('reportIssue', problem))).ok).toBe(false);
    expect((await worker.submit(worker.message('ack', target))).ok).toBe(true);
    const report = worker.message('reportIssue', problem);
    const reportTime = service.now() + 5000;
    service.at(reportTime);
    expect((await worker.submit(report)).ok).toBe(true);
    expect((await worker.submit(report)).ok).toBe(true);
    expect((await worker.submit(worker.message('reportIssue', problem))).ok).toBe(true);
    expect((await worker.submit(worker.message('complete', target))).ok).toBe(false);
    expect((await owner.submit(owner.message('resume', target))).ok).toBe(false);
    const blocked = await owner.snapshot();
    expect(blocked.tasks.find((t) => t.stationId === station.id)).toMatchObject({
      state: 'BLOCKED',
      issueNote: note,
      issueReportedBy: reporter,
      issueReportedAt: reportTime,
    });
    expect(blocked.tasks.find((t) => t.stationId === other.id)).toMatchObject({
      state: 'PENDING',
      issueNote: '',
    });
    expect((await colleague.submit(colleague.message('ack', target))).ok).toBe(true);
    expect((await colleague.submit(colleague.message('complete', target))).ok).toBe(true);
    await colleague.snapshot();
    expect(JSON.stringify(colleague.frames)).not.toContain(note);
    const resume = worker.message('resume', target);
    expect((await worker.submit(resume)).ok).toBe(true);
    expect((await worker.submit(resume)).ok).toBe(true);
    expect((await worker.snapshot()).tasks).toMatchObject([{
      state: 'ACKNOWLEDGED', issueNote: '', issueReportedBy: null, issueReportedAt: null,
    }]);
    expect((await worker.submit(worker.message('complete', target))).ok).toBe(true);
    expect((await worker.submit(worker.message('reportIssue', problem))).ok).toBe(false);
    const finished = await owner.snapshot();
    expect(finished.tasks.map((t) => t.state)).toEqual(['COMPLETED', 'COMPLETED']);
    const transitions = finished.events.filter(
      (e) => e.payload.commandId === target.commandId && e.payload.stationId === station.id,
    );
    expect(transitions.map((e) => e.type).reverse()).toEqual([
      'command.published',
      'command.acknowledged',
      'command.issueReported',
      'command.resumed',
      'command.completed',
    ]);
    expect(transitions.find((e) => e.type === 'command.issueReported')?.payload.summary).toContain(note);
  });

  it('提交后回复丢失，关闭并重新打开数据库后按原编号可取回结果', async () => {
    const { activity, owner, worker, station, cookie } = await room();
    const publish = owner.message('publish', { stationId: station.id, text: '确认席位' });
    // Only the worker observes the committed change; the sender abandons its connection without processing a reply.
    owner.socket.removeAllListeners('message');
    owner.socket.send(JSON.stringify(publish));
    const arrived = await worker.wait(
      (f) => !!f.snapshot?.tasks.some((task) => task.text === '确认席位'),
    );
    const id = arrived.snapshot!.tasks[0].id;
    expect((await worker.submit(worker.message('ack', { commandId: id }))).ok).toBe(true);
    await Promise.all([owner.close(), worker.close()]);
    await service.restart();
    const lookup = '/api/activities/' + activity.id + '/requests/' + publish.requestId;
    expect(await service.json(lookup, undefined, service.owner)).toMatchObject({
      ok: true,
      commandId: id,
    });
    expect((await service.http(lookup, undefined, cookie)).status).toBe(404);
    const restoredOwner = await open(activity.id, service.owner);
    const restoredWorker = await open(activity.id, cookie);
    expect(await restoredOwner.submit(publish)).toMatchObject({ ok: true, commandId: id });
    const snapshot = await restoredWorker.snapshot();
    expect(snapshot.tasks).toHaveLength(1);
    expect(snapshot.tasks[0]).toMatchObject({ id, state: 'ACKNOWLEDGED' });
    expect((await restoredWorker.submit(restoredWorker.message('complete', { commandId: id }))).ok).toBe(
      true,
    );
  });

  it('同身份的多个页面保持独立连接；丢弃实时推送后周期快照修复岗位状态', async () => {
    const { activity, worker, owner, station, cookie } = await room();
    const extra = await open(activity.id, cookie);
    await extra.close();
    expect((await owner.snapshot()).online).toContain(station.id);
    expect(
      (await worker.submit(worker.message('ready', { readiness: 'ISSUE', note: '需要更多签到表' }))).ok,
    ).toBe(true);
    const ownerView = await owner.snapshot();
    expect(ownerView.stations.find((s) => s.id === station.id)?.readiness).toBe('ISSUE');
    const resetWorker = await open(activity.id, cookie);
    const latestSocket = service.sockets().at(-1)!;
    const lostPush = vi.spyOn(latestSocket, 'send').mockImplementation(() => {});
    try {
      expect(
        (await owner.submit(owner.message('publish', { stationId: station.id, text: '发送备用签到表' })))
          .ok,
      ).toBe(true);
      expect(lostPush.mock.calls.some((args) => String(args[0]).includes('发送备用签到表'))).toBe(true);
      expect(resetWorker.frames.flatMap((f) => f.snapshot?.tasks ?? [])).toHaveLength(0);
    } finally {
      lostPush.mockRestore();
    }
    const repaired = await resetWorker.wait(
      (f) => !!f.snapshot?.tasks.some((task) => task.text === '发送备用签到表'),
    );
    expect(repaired.snapshot!.throughSeq).toBeGreaterThan(ownerView.throughSeq);
    await Promise.all([worker.close(), resetWorker.close()]);
    await owner.wait(
      (f) => f.type === 'snapshot' && !f.snapshot!.online.includes(station.id),
      owner.frames.length,
    );
  });

  it('快照请求与发令交错，岗位最终收齐任务，已应用水位按顺序前进', async () => {
    const { owner, worker, station } = await room();
    const since = worker.frames.length;
    const publishes = [];
    for (const text of ['门口签到', '清点座位', '引导入场']) {
      worker.socket.send(JSON.stringify({ type: 'sync' }));
      publishes.push(owner.submit(owner.message('publish', { stationId: station.id, text })));
    }
    expect((await Promise.all(publishes)).every((result) => result.ok)).toBe(true);
    const state = await worker.wait((f) => f.snapshot?.tasks.length === 3, since);
    expect(state.snapshot!.tasks.map((t) => t.text).sort()).toEqual(
      ['门口签到', '清点座位', '引导入场'].sort(),
    );
    const watermarks = worker.frames
      .slice(since)
      .flatMap((f) => (f.snapshot ? [f.snapshot.throughSeq] : []));
    expect(watermarks).toEqual([...watermarks].sort((a, b) => a - b));
  });

  it('新注册负责人只能管理自己的虚构活动，原负责人和同浏览器的岗位仍可工作', async () => {
    const { activity, station, cookie, worker, owner } = await room();
    const managerSession = '/api/session?role=manager';
    const oldManager = await service.json<{ actorId: string }>(managerSession, undefined, service.owner);
    const sameBrowser = service.owner + '; ' + cookie;
    const newAccount = { username: '虚构比赛负责人', password: service.password + '2' };
    const duplicate = await service.http(
      '/api/register',
      { ...newAccount, username: service.username },
      sameBrowser,
    );
    expect(duplicate.status).toBe(409);
    expect(await service.json(managerSession, undefined, sameBrowser)).toMatchObject(oldManager);

    const closed = new Promise<number>((resolve) => owner.socket.once('close', resolve));
    const registered = await service.http('/api/register', newAccount, sameBrowser);
    expect(registered.status).toBe(201);
    const secondManager = registered.headers.get('set-cookie')!.split(';')[0];
    const currentBrowser = secondManager + '; ' + cookie;
    const current = await service.json<{ actorId: string }>(managerSession, undefined, currentBrowser);
    expect(current).toMatchObject({ role: 'manager', username: newAccount.username });
    expect(current.actorId).not.toBe(oldManager.actorId);
    expect(await closed).toBe(1008);
    expect((await service.http(managerSession, undefined, service.owner)).status).toBe(401);
    expect(await service.json('/api/session?role=station', undefined, currentBrowser)).toMatchObject({
      role: 'station',
      stationId: station.id,
      activityId: activity.id,
    });
    expect((await worker.submit(worker.message('ready', { readiness: 'READY' }))).ok).toBe(true);

    const login = await service.http('/api/login', {
      username: service.username,
      password: service.password,
    });
    expect(login.status).toBe(200);
    const originalManager = login.headers.get('set-cookie')!.split(';')[0];
    const activities = '/api/activities?role=manager';
    expect(await service.json(activities, undefined, currentBrowser)).toEqual([]);
    const race = await service.json<{ id: string }>(activities, { name: '虚构校园赛' }, currentBrowser);
    expect(await service.json(activities, undefined, currentBrowser)).toMatchObject([{ id: race.id }]);
    expect(await service.json(activities, undefined, originalManager)).toMatchObject([
      { id: activity.id },
    ]);
    const oldPath = '/api/activities/' + activity.id;
    const newPath = '/api/activities/' + race.id;
    expect((await service.http(oldPath + '/snapshot', undefined, secondManager)).status).toBe(403);
    expect((await service.http(oldPath + '/stations', { name: '虚构岗位' }, secondManager)).status).toBe(
      403,
    );
    expect(
      (await service.http(oldPath + '/stations/' + station.id + '/invite', {}, secondManager)).status,
    ).toBe(403);
    expect((await service.http(newPath + '/records', undefined, originalManager)).status).toBe(403);
    await expectDeniedUpgrade(service, activity.id, secondManager, service.origin);
    await expectDeniedUpgrade(service, race.id, originalManager, service.origin);

    const start = await service.json<{ id: string }>(
      newPath + '/stations',
      { name: '虚构检录岗' },
      secondManager,
    );
    const raceOwner = await open(race.id, secondManager);
    expect(
      (
        await raceOwner.submit(
          raceOwner.message('publish', { stationId: start.id, text: '核对检录名单' }),
        )
      ).ok,
    ).toBe(true);
    const originalOwner = await open(activity.id, originalManager);
    const originalView = await originalOwner.snapshot();
    expect(originalView.stations).toMatchObject([{ id: station.id, readiness: 'READY' }]);
    expect(originalView.tasks).toHaveLength(0);
  });

  it('讲座与迎新可独立配置，HTTP、升级握手和岗位消息都检查边界', async () => {
    const { activity, station, cookie, owner, worker } = await room();
    const otherActivity = await service.activity('迎新活动', '迎新');
    const welcome = await service.station(otherActivity.id, '报到');
    const welcomeWorker = await open(otherActivity.id, await welcome.join());
    const hall = await service.station(activity.id, '会场');
    const hallWorker = await open(activity.id, await hall.join());
    expect((await service.http('/api/session')).status).toBe(401);
    expect(
      (await service.http('/api/activities/' + otherActivity.id + '/snapshot', undefined, cookie))
        .status,
    ).toBe(403);
    expect(
      (
        await service.http(
          '/api/activities/' + activity.id + '/stations',
          { name: '越权', description: '' },
          cookie,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await service.http(
          '/api/activities/' + activity.id + '/stations',
          { name: '跨来源', description: '' },
          service.owner,
          'https://invalid.example',
        )
      ).status,
    ).toBe(403);
    expect((await service.http('/api/join', { token: station.token })).ok).toBe(false);
    await expectDeniedUpgrade(service, otherActivity.id, cookie, service.origin);
    await expectDeniedUpgrade(service, activity.id, cookie, 'https://invalid.example');
    await expectDeniedUpgrade(service, activity.id, '', service.origin);
    expect(
      (await worker.submit(worker.message('publish', { stationId: station.id, text: '越权发令' }))).ok,
    ).toBe(false);
    expect(
      (await owner.submit(owner.message('publish', { stationId: welcome.id, text: '跨活动岗位' }))).ok,
    ).toBe(false);
    const ticket = await owner.submit(
      owner.message('publish', { stationId: station.id, text: '讲座签到本' }),
    );
    expect(ticket.ok).toBe(true);
    expect(
      (await hallWorker.submit(hallWorker.message('ack', { commandId: ticket.commandId }))).ok,
    ).toBe(false);
    expect(
      (await worker.submit(worker.message('ready', { readiness: 'READY' }, undefined, otherActivity.id)))
        .ok,
    ).toBe(false);
    const permitted = await worker.snapshot();
    expect(permitted.stations.map((s) => s.id)).toEqual([station.id]);
    expect(permitted.tasks).toHaveLength(1);
    const notes = await service.http(
      '/api/activities/' + otherActivity.id + '/records',
      undefined,
      cookie,
    );
    expect(notes.status).toBe(403);
    await welcomeWorker.snapshot();
    await hallWorker.snapshot();
    for (const peer of [welcomeWorker, hallWorker]) {
      expect(JSON.stringify(peer.frames)).not.toContain('讲座签到本');
      expect(JSON.stringify(peer.frames)).not.toContain(ticket.commandId);
    }
  });

  it('补发同一人员使旧链接失效，兑换仅替换本人会话；同岗其他人保留，到期链接不能使用', async () => {
    const activity = await service.activity('虚构设施巡查', '虚构课程测试');
    const station = await service.station(activity.id, '虚构器材岗');
    const path = '/api/activities/' + activity.id + '/stations/' + station.id + '/invitations';
    type Invitation = { memberId: string; url: string; expiresAt: number; inviteVersion: string };
    const created = await service.json<{ invitations: Invitation[] }>(path, { count: 1 }, service.owner);
    const memberId = created.invitations[0].memberId;
    const oldToken = new URLSearchParams(new URL(created.invitations[0].url).hash.slice(1)).get('token');
    async function replace() {
      const invite = await service.json<Invitation>(path + '/' + memberId + '/renew', {}, service.owner);
      return {
        token: new URLSearchParams(new URL(invite.url).hash.slice(1)).get('token'),
        expiresAt: invite.expiresAt,
        inviteVersion: invite.inviteVersion,
      };
    }
    const invite = await replace();
    expect(invite.expiresAt).toBe(created.invitations[0].expiresAt);
    expect(invite.inviteVersion).toEqual(expect.any(String));
    expect(invite.inviteVersion).not.toBe(created.invitations[0].inviteVersion);
    const snapshot = await (await open(activity.id, service.owner)).snapshot();
    expect(snapshot.staff.find((member) => member.id === memberId)?.inviteVersion).toBe(
      invite.inviteVersion,
    );
    expect((await service.http('/api/join', { token: invite.inviteVersion })).ok).toBe(false);
    expect((await service.http('/api/join', { token: oldToken })).ok).toBe(false);
    // 新增人员邀请不会替换整岗；最初那份邀请仍可供另一位虚构人员加入。
    const colleagueCookie = await station.join();
    const colleague = await open(activity.id, colleagueCookie);
    const join = await service.http('/api/join', { token: invite.token });
    expect(join.ok).toBe(true);
    const cookie = join.headers.get('set-cookie')!.split(';')[0];
    expect(join.headers.get('set-cookie')).toMatch(/HttpOnly/i);
    const worker = await open(activity.id, cookie);
    const closed = new Promise<number>((resolve) => worker.socket.once('close', resolve));
    const second = await replace();
    expect((await service.http('/api/session', undefined, cookie)).status).toBe(200);
    expect((await service.http('/api/join', { token: second.token })).ok).toBe(true);
    expect(await closed).toBe(1008);
    expect((await service.http('/api/session', undefined, cookie)).status).toBe(401);
    expect((await service.http('/api/session', undefined, colleagueCookie)).status).toBe(200);
    expect((await colleague.snapshot()).attendance).toEqual([
      { stationId: station.id, invitedCount: 2, arrivedCount: 0 },
    ]);
    const expired = await replace();
    service.at(expired.expiresAt);
    expect((await service.http('/api/join', { token: expired.token })).ok).toBe(false);
  });
});

async function expectDeniedUpgrade(
  service: TestService,
  activityId: string,
  cookie: string,
  origin: string,
) {
  const url = service.origin.replace(/^http/, 'ws') + '/ws?activityId=' + encodeURIComponent(activityId);
  const code = await new Promise<number>((resolve, reject) => {
    const socket = new WebSocket(url, { origin, headers: { cookie } });
    const timer = setTimeout(() => {
      socket.terminate();
      reject(new Error('未拒绝未授权的连接'));
    }, 2000);
    socket.on('error', () => clearTimeout(timer));
    socket.once('unexpected-response', (_request, response) => {
      clearTimeout(timer);
      response.resume();
      socket.terminate();
      resolve(response.statusCode!);
    });
    socket.once('message', () => {
      clearTimeout(timer);
      socket.terminate();
      reject(new Error('未授权连接收到业务数据'));
    });
    socket.once('close', (closeCode) => {
      clearTimeout(timer);
      resolve(closeCode);
    });
  });
  expect([401, 403, 1008, 4401, 4403]).toContain(code);
}

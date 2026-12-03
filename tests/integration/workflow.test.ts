import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { Peer } from '../fixtures/peer.js';
import { startService, type TestService } from '../fixtures/service.js';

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
    const created = await service.json<{ invitations: { memberId: string; url: string }[] }>(
      path,
      { count: 1 },
      service.owner,
    );
    const memberId = created.invitations[0].memberId;
    const oldToken = new URLSearchParams(new URL(created.invitations[0].url).hash.slice(1)).get('token');
    async function replace() {
      const invite = await service.json<{ url: string; expiresAt: number }>(
        path + '/' + memberId + '/renew',
        {},
        service.owner,
      );
      return {
        token: new URLSearchParams(new URL(invite.url).hash.slice(1)).get('token'),
        expiresAt: invite.expiresAt,
      };
    }
    const invite = await replace();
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

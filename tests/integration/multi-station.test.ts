import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BusinessEvent, Snapshot } from '@stagelink/contracts';
import { Peer } from '../fixtures/peer.js';
import { startService, type TestService } from '../fixtures/service.js';

// 本文件所有活动、岗位与指令均为虚构课程演练数据。
describe('多岗位指令的真实 WebSocket 与 HTTP 视图', () => {
  let service: TestService;
  let peers: Peer[];

  beforeEach(async () => {
    service = await startService();
    peers = [];
  });

  afterEach(async () => {
    await Promise.all(peers.map((peer) => peer.close()));
    await service.close();
  });

  async function open(activityId: string, cookie: string) {
    const peer = await Peer.connect(service, activityId, cookie);
    peers.push(peer);
    return peer;
  }

  async function room() {
    const activity = await service.activity('虚构入口联动演练', '虚构演练');
    const checkIn = await service.station(activity.id, '签到岗');
    const guide = await service.station(activity.id, '引导岗');
    const checkInCookie = await checkIn.join();
    const guideCookie = await guide.join();
    return {
      activity,
      checkIn,
      guide,
      checkInCookie,
      guideCookie,
      owner: await open(activity.id, service.owner),
      checkInWorker: await open(activity.id, checkInCookie),
      guideWorker: await open(activity.id, guideCookie),
    };
  }

  it('一条指令两个独立回执；岗位在快照、记录和实时事件中只见自己的目标', async () => {
    const { activity, checkIn, guide, owner, checkInWorker, guideWorker, checkInCookie, guideCookie } =
      await room();
    const unrelated = await service.station(activity.id, '器材岗');
    const unrelatedCookie = await unrelated.join();
    const unrelatedWorker = await open(activity.id, unrelatedCookie);
    const text = '请确认入口准备情况';
    const result = await owner.submit(
      owner.message('publish', { stationIds: [checkIn.id, guide.id], text }),
    );
    expect(result).toMatchObject({ ok: true, commandId: expect.any(String) });
    const commandId = result.commandId!;
    const published = await owner.snapshot();
    expect(published.tasks).toHaveLength(2);
    expect(new Set(published.tasks.map((task) => task.id))).toEqual(new Set([commandId]));
    expect(published.tasks.every((task) => task.state === 'PENDING')).toBe(true);

    // 第一岗位确认并完成，同一 commandId 的另一个目标仍保持待确认。
    expect((await checkInWorker.submit(checkInWorker.message('ack', { commandId }))).ok).toBe(true);
    expect((await checkInWorker.submit(checkInWorker.message('complete', { commandId }))).ok).toBe(true);
    const completed = await owner.wait(
      (frame) =>
        frame.snapshot?.tasks.some(
          (task) => task.id === commandId && task.stationId === checkIn.id && task.state === 'COMPLETED',
        ) === true,
    );
    expect(completed.snapshot!.tasks.find((task) => task.stationId === guide.id)).toMatchObject({
      id: commandId,
      state: 'PENDING',
      acknowledgedAt: null,
      completedAt: null,
    });
    expect((await unrelatedWorker.submit(unrelatedWorker.message('ack', { commandId }))).code).toBe(
      'FORBIDDEN',
    );
    expect(
      (await guideWorker.submit(guideWorker.message('publish', { stationIds: [guide.id], text }))).code,
    ).toBe('FORBIDDEN');

    for (const [station, cookie, peer, expectedState] of [
      [checkIn, checkInCookie, checkInWorker, 'COMPLETED'],
      [guide, guideCookie, guideWorker, 'PENDING'],
    ] as const) {
      const wsView = await peer.snapshot();
      const httpView = await service.json<Snapshot>(
        '/api/activities/' + activity.id + '/snapshot',
        undefined,
        cookie,
      );
      for (const view of [wsView, httpView]) {
        expect(view.stations.map((item) => item.id)).toEqual([station.id]);
        expect(view.tasks).toHaveLength(1);
        expect(view.tasks[0]).toMatchObject({
          id: commandId,
          stationId: station.id,
          state: expectedState,
        });
        expect(view.events.every((event) => event.payload.stationId === station.id)).toBe(true);
      }
      const records = await service.json<BusinessEvent[]>(
        '/api/activities/' + activity.id + '/records',
        undefined,
        cookie,
      );
      expect(records.every((event) => event.payload.stationId === station.id)).toBe(true);
      expect(
        peer.frames.flatMap((frame) => (frame.event ? [frame.event.payload.stationId] : [])),
      ).not.toContain(station.id === checkIn.id ? guide.id : checkIn.id);
    }
    await unrelatedWorker.snapshot();
    expect(JSON.stringify(unrelatedWorker.frames)).not.toContain(text);
    expect(JSON.stringify(unrelatedWorker.frames)).not.toContain(commandId);
    const guideFrames = JSON.stringify(guideWorker.frames);
    expect(guideFrames).not.toContain('确认收到 · ' + text);
    expect(guideFrames).not.toContain('报告完成 · ' + text);
  });

  it('发布回复丢失并重启服务，原请求重试仍只有一个指令和每岗一个目标', async () => {
    const { activity, checkIn, guide, owner, checkInWorker, guideWorker, checkInCookie } = await room();
    const text = '虚构断线恢复演练';
    const publish = owner.message('publish', { stationIds: [checkIn.id, guide.id], text });
    // 发送方放弃读取回复，由岗位快照证明事务已经提交。
    owner.socket.removeAllListeners('message');
    owner.socket.send(JSON.stringify(publish));
    const delivered = await checkInWorker.wait(
      (frame) => frame.snapshot?.tasks.some((task) => task.text === text) === true,
    );
    const commandId = delivered.snapshot!.tasks[0].id;
    await guideWorker.wait(
      (frame) => frame.snapshot?.tasks.some((task) => task.id === commandId) === true,
    );
    await checkInWorker.submit(checkInWorker.message('ack', { commandId }));
    await Promise.all(peers.map((peer) => peer.close()));
    await service.restart();

    const lookupPath = '/api/activities/' + activity.id + '/requests/' + publish.requestId;
    expect(await service.json(lookupPath, undefined, service.owner)).toMatchObject({
      ok: true,
      commandId,
    });
    expect((await service.http(lookupPath, undefined, checkInCookie)).status).toBe(404);
    const restoredOwner = await open(activity.id, service.owner);
    expect(
      await restoredOwner.submit({
        ...publish,
        payload: { stationIds: [guide.id, checkIn.id], text, ackDeadline: null },
      }),
    ).toMatchObject({ ok: true, commandId });
    const restored = await restoredOwner.snapshot();
    expect(restored.tasks).toHaveLength(2);
    expect(restored.tasks.filter((task) => task.id === commandId)).toHaveLength(2);
    expect(restored.tasks.find((task) => task.stationId === checkIn.id)?.state).toBe('ACKNOWLEDGED');
    expect(restored.tasks.find((task) => task.stationId === guide.id)?.state).toBe('PENDING');
    expect(restored.events.filter((event) => event.type === 'command.published')).toHaveLength(2);
    expect(
      (
        await restoredOwner.submit({
          ...publish,
          payload: { stationIds: [checkIn.id], text },
        })
      ).code,
    ).toBe('IDEMPOTENCY_CONFLICT');
    const restoredWorker = await open(activity.id, checkInCookie);
    expect((await restoredWorker.snapshot()).tasks).toHaveLength(1);
  });

  it('多岗中的跨活动目标导致整次拒绝，旧单岗位字段仍可发布和回执', async () => {
    const { checkIn, guide, owner, checkInWorker, guideWorker } = await room();
    const other = await service.activity('虚构另一演练', '虚构演练');
    const otherStation = await service.station(other.id, '其他活动岗');
    const invalid = owner.message('publish', {
      stationIds: [checkIn.id, otherStation.id, guide.id],
      text: '不应部分发布',
    });
    expect((await owner.submit(invalid)).code).toBe('FORBIDDEN');
    expect((await owner.snapshot()).tasks).toEqual([]);
    expect((await checkInWorker.snapshot()).tasks).toEqual([]);
    expect((await guideWorker.snapshot()).tasks).toEqual([]);
    expect((await owner.submit(invalid)).code).toBe('FORBIDDEN');
    const legacy = owner.message('publish', { stationId: checkIn.id, text: '旧单岗流程演练' });
    const result = await owner.submit(legacy);
    expect(result.ok).toBe(true);
    expect(
      await owner.submit({ ...legacy, payload: { stationIds: [checkIn.id], text: '旧单岗流程演练' } }),
    ).toEqual(result);
    expect(
      (await checkInWorker.submit(checkInWorker.message('ack', { commandId: result.commandId }))).ok,
    ).toBe(true);
    expect(
      (await checkInWorker.submit(checkInWorker.message('complete', { commandId: result.commandId })))
        .ok,
    ).toBe(true);
    expect((await owner.snapshot()).tasks).toHaveLength(1);
    expect((await guideWorker.snapshot()).tasks).toEqual([]);
  });
});

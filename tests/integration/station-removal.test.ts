import { once } from 'node:events';
import { expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { Peer } from '../fixtures/peer.js';
import { startService } from '../fixtures/service.js';

it('删除岗位会关闭原会话和对讲，保留历史回执，同名新岗位独立工作', async () => {
  const service = await startService();
  try {
    const activity = await service.activity('虚构校园跑', '课程测试');
    // 旧活动可有按参赛身份命名的岗位；归档时仍应保留其原名和回执。
    const station = await service.station(activity.id, '虚构运动员');
    const other = await service.station(activity.id, '虚构裁判');
    const base = '/api/activities/' + activity.id + '/stations/' + station.id;
    const memberCookie = await service.http('/api/join', { token: station.token, name: '虚构小王' });
    const cookie = memberCookie.headers.get('set-cookie')!.split(';')[0];
    const worker = await Peer.connect(service, activity.id, cookie);
    const manager = await Peer.connect(service, activity.id, service.owner);
    const otherWorker = await Peer.connect(service, activity.id, await other.join());
    const voiceUrl = new URL('/ws/voice', service.origin);
    voiceUrl.protocol = 'ws:';
    voiceUrl.search = new URLSearchParams({
      activityId: activity.id,
      stationId: station.id,
      role: 'manager',
    }).toString();
    const voice = new WebSocket(voiceUrl, {
      origin: service.origin,
      headers: { cookie: service.owner },
    });
    await once(voice, 'open');
    const unused = await service.json<{ url: string }>(base + '/invite', {}, service.owner);
    const invite = new URLSearchParams(new URL(unused.url).hash.slice(1)).get('token');
    await worker.submit(worker.message('arrive', {}));
    const published = await manager.submit(
      manager.message('publish', {
        stationId: station.id,
        text: '虚构赛前检录',
      }),
    );
    await worker.submit(worker.message('ack', { commandId: published.commandId }));
    const pending = await manager.submit(
      manager.message('publish', {
        stationId: station.id,
        text: '虚构计时准备',
        ackDeadline: service.now() + 100,
      }),
    );
    expect((await service.http(base + '/remove', {}, cookie)).status).toBe(403);
    const foreign = await service.http('/api/register', {
      username: '虚构其他负责人',
      password: service.password,
    });
    const foreignCookie = foreign.headers.get('set-cookie')!.split(';')[0];
    expect((await service.http(base + '/remove', {}, foreignCookie)).status).toBe(403);

    const workerClosed = once(worker.socket, 'close');
    const voiceClosed = once(voice, 'close');
    const removed = await Promise.all(
      [1, 2].map(() => service.http(base + '/remove', {}, service.owner)),
    );
    expect(removed.map((r) => r.status)).toEqual([204, 204]);
    expect((await workerClosed)[0]).toBe(1008);
    expect((await voiceClosed)[0]).toBe(1008);
    expect((await service.http('/api/session', undefined, cookie)).status).toBe(401);
    expect((await service.http('/api/join', { token: invite, name: '虚构新人' })).status).toBe(403);
    expect((await service.http(base + '/invite', {}, service.owner)).status).toBe(403);
    const after = await manager.snapshot();
    expect(after.stations.map((s) => s.id)).toEqual([other.id]);
    expect(after.attendance.map((s) => s.stationId)).toEqual([other.id]);
    expect(after.staff.every((m) => m.stationId === other.id)).toBe(true);
    expect(after.online).not.toContain(station.id);
    expect(after.archivedStations).toEqual([{ id: station.id, name: '虚构运动员' }]);
    expect(after.events.filter((e) => e.type === 'station.removed')).toHaveLength(1);
    const history = after.tasks.find((t) => t.id === published.commandId);
    expect(history?.memberReceipts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ memberName: '虚构小王', acknowledgedAt: service.now() }),
        expect.objectContaining({ memberName: '待加入人员 2', acknowledgedAt: null }),
      ]),
    );
    expect((await otherWorker.snapshot()).archivedStations).toBeUndefined();
    expect(
      (await manager.submit(manager.message('publish', { stationId: station.id, text: '虚构旧岗' }))).ok,
    ).toBe(false);

    const successor = await service.station(activity.id, '虚构运动员');
    expect(successor.id).not.toBe(station.id);
    const successorCookie = await successor.join();
    service.at(service.now() + 1000);
    await service.restart();
    const current = await Peer.connect(service, activity.id, successorCookie);
    expect((await current.snapshot()).tasks).toEqual([]);
    const owner = await Peer.connect(service, activity.id, service.owner);
    const restored = await owner.snapshot();
    expect(restored.archivedStations).toEqual(after.archivedStations);
    expect(restored.tasks.find((t) => t.id === pending.commandId)?.state).toBe('PENDING');
    expect(restored.attendance.find((s) => s.stationId === successor.id)?.arrivedCount).toBe(0);
    expect(
      (await owner.submit(owner.message('publish', { stationId: successor.id, text: '虚构新一轮检录' })))
        .ok,
    ).toBe(true);
    expect((await current.snapshot()).tasks.map((t) => t.text)).toEqual(['虚构新一轮检录']);
  } finally {
    await service.close();
  }
});

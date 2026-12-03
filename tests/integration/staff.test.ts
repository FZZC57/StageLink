import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Session } from '@stagelink/contracts';
import { Peer } from '../fixtures/peer.js';
import { startService, type TestService } from '../fixtures/service.js';

// 本文件的活动、人员、岗位和动作均为虚构课程测试数据。
type Invitation = { memberId: string; name: string; url: string; expiresAt: number };

describe('人员邀请与独立到岗的 HTTP/WebSocket 流程', () => {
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
    const activity = await service.activity('虚构多人协同演练', '虚构测试');
    const station = await service.json<{ id: string }>(
      '/api/activities/' + activity.id + '/stations',
      { name: '虚构签到岗', description: '' },
      service.owner,
    );
    const path = '/api/activities/' + activity.id + '/stations/' + station.id;
    return { activity, station, path, owner: await open(activity.id, service.owner) };
  }

  function token(invitation: Invitation) {
    return new URLSearchParams(new URL(invitation.url).hash.slice(1)).get('token')!;
  }

  async function join(invitation: Invitation, name: string) {
    const response = await service.http('/api/join', { token: token(invitation), name });
    expect(response.status).toBe(200);
    return response.headers.get('set-cookie')!.split(';')[0];
  }

  it('每人一份邀请，同岗加入不互踢；到岗按成员去重，断线和重启不改变人数', async () => {
    const { activity, station, path, owner } = await room();
    const created = await service.json<{ invitations: Invitation[] }>(
      path + '/invitations',
      { count: 3 },
      service.owner,
    );
    expect(created.invitations).toHaveLength(3);
    expect(new Set(created.invitations.map((invite) => invite.memberId)).size).toBe(3);
    const before = await owner.snapshot();
    expect(before.attendance).toEqual([{ stationId: station.id, invitedCount: 3, arrivedCount: 0 }]);
    expect(before.staff.every((member) => member.arrivedAt === null)).toBe(true);
    const [a, b] = await Promise.all([
      join(created.invitations[0], '虚构小林'),
      join(created.invitations[1], '虚构小陈'),
    ]);
    const sessionA = await service.json<Session>('/api/session', undefined, a);
    const sessionB = await service.json<Session>('/api/session', undefined, b);
    expect(sessionA).toMatchObject({ actorId: created.invitations[0].memberId, stationId: station.id });
    expect(sessionB).toMatchObject({ actorId: created.invitations[1].memberId, stationId: station.id });
    expect(sessionA.actorId).not.toBe(sessionB.actorId);
    const workerA = await open(activity.id, a);
    const workerB = await open(activity.id, b);
    expect((await owner.snapshot()).attendance).toEqual(before.attendance);
    const command = await owner.submit(
      owner.message('publish', { stationId: station.id, text: '虚构共享任务' }),
    );
    expect((await workerA.snapshot()).tasks[0].id).toBe(command.commandId);
    expect((await workerB.snapshot()).tasks[0].id).toBe(command.commandId);

    const arrive = workerA.message('arrive', {}, 'same-request-id');
    expect((await workerA.submit(arrive)).ok).toBe(true);
    expect((await workerA.submit(arrive)).ok).toBe(true);
    expect((await workerA.submit(workerA.message('arrive', {}))).ok).toBe(true);
    const oneArrived = await owner.snapshot();
    expect(oneArrived.attendance).toEqual([{ stationId: station.id, invitedCount: 3, arrivedCount: 1 }]);
    expect(oneArrived.staff.find((member) => member.id === sessionB.actorId)?.arrivedAt).toBeNull();
    expect((await workerB.submit(workerB.message('arrive', {}, 'same-request-id'))).ok).toBe(true);
    const bothArrived = await owner.snapshot();
    expect(bothArrived.attendance).toEqual([
      { stationId: station.id, invitedCount: 3, arrivedCount: 2 },
    ]);
    expect(bothArrived.events.filter((event) => event.type === 'staff.arrived')).toHaveLength(2);
    expect(bothArrived.tasks[0].state).toBe('PENDING');
    await workerA.close();
    const anotherTab = await open(activity.id, b);
    expect((await anotherTab.snapshot()).attendance).toEqual(bothArrived.attendance);
    await Promise.all(peers.map((peer) => peer.close()));
    await service.restart();
    const restoredOwner = await open(activity.id, service.owner);
    const restored = await restoredOwner.snapshot();
    expect(restored.attendance).toEqual(bothArrived.attendance);
    expect(restored.staff).toEqual(bothArrived.staff);
    const restoredWorker = await open(activity.id, a);
    expect((await restoredWorker.submit(arrive)).ok).toBe(true);
    expect(
      (await restoredOwner.snapshot()).events.filter((event) => event.type === 'staff.arrived'),
    ).toHaveLength(2);
    const renewed = await service.json<Invitation>(
      path + '/invitations/' + sessionA.actorId + '/renew',
      {},
      service.owner,
    );
    const replacement = await join(renewed, '虚构小林');
    expect((await service.http('/api/session', undefined, a)).status).toBe(401);
    expect((await service.http('/api/session', undefined, b)).status).toBe(200);
    expect((await service.json<Session>('/api/session', undefined, replacement)).actorId).toBe(
      sessionA.actorId,
    );
    const afterRenewal = await restoredOwner.snapshot();
    expect(afterRenewal.attendance).toEqual(bothArrived.attendance);
    expect(afterRenewal.staff.find((member) => member.id === sessionA.actorId)?.arrivedAt).toBe(
      bothArrived.staff.find((member) => member.id === sessionA.actorId)?.arrivedAt,
    );
  });

  it('同一邀请码并发兑换只有一次成功，Origin、岗位及活动边界继续生效', async () => {
    const { activity, station, path, owner } = await room();
    const created = await service.json<{ invitations: Invitation[] }>(
      path + '/invitations',
      { count: 1 },
      service.owner,
    );
    const invitation = created.invitations[0];
    const responses = await Promise.all([
      service.http('/api/join', { token: token(invitation), name: '虚构小林' }),
      service.http('/api/join', { token: token(invitation), name: '虚构小陈' }),
    ]);
    expect(responses.map((response) => response.status).sort()).toEqual([200, 403]);
    const cookie = responses
      .find((response) => response.ok)!
      .headers.get('set-cookie')!
      .split(';')[0];
    const worker = await open(activity.id, cookie);
    const other = await service.station(activity.id, '虚构引导岗');
    const otherCookie = await other.join();
    const otherWorker = await open(activity.id, otherCookie);
    const otherActivity = await service.activity('虚构其他活动', '虚构测试');
    for (const [url, body, actor, origin] of [
      [path + '/invitations', { count: 1 }, cookie, service.origin],
      [path + '/invitations', { count: 1 }, service.owner, 'https://unrelated.example'],
      [path + '/invitations/' + invitation.memberId + '/renew', {}, otherCookie, service.origin],
      [
        '/api/activities/' +
          activity.id +
          '/stations/' +
          other.id +
          '/invitations/' +
          invitation.memberId +
          '/renew',
        {},
        service.owner,
        service.origin,
      ],
      [
        '/api/activities/' + otherActivity.id + '/stations/' + station.id + '/invitations',
        { count: 1 },
        service.owner,
        service.origin,
      ],
    ] as const) {
      expect((await service.http(url, body, actor, origin)).status).toBe(403);
    }
    for (const amount of [0, 101, 1.5]) {
      expect((await service.http(path + '/invitations', { count: amount }, service.owner)).status).toBe(
        400,
      );
    }
    expect((await worker.submit(worker.message('arrive', {}))).ok).toBe(true);
    const permitted = await worker.snapshot();
    expect(permitted.staff).toHaveLength(1);
    expect(permitted.staff[0].id).toBe(invitation.memberId);
    expect(permitted.attendance).toEqual([{ stationId: station.id, invitedCount: 1, arrivedCount: 1 }]);
    const hidden = await otherWorker.snapshot();
    expect(hidden.staff.every((member) => member.stationId === other.id)).toBe(true);
    expect(JSON.stringify(otherWorker.frames)).not.toContain(invitation.memberId);
    expect(JSON.stringify(otherWorker.frames)).not.toContain('虚构小林');
    expect(JSON.stringify(permitted)).not.toContain(token(invitation));
    const manager = await owner.snapshot();
    expect(manager.attendance.find((entry) => entry.stationId === station.id)).toMatchObject({
      invitedCount: 1,
      arrivedCount: 1,
    });
    expect(
      manager.events.filter(
        (event) => event.type === 'staff.joined' && event.payload.stationId === station.id,
      ),
    ).toHaveLength(1);
  });
});

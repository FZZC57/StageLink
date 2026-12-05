import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BusinessEvent, Session, Snapshot } from '@stagelink/contracts';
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

  it('定向发令固定个人收件人，同岗未选人员不能读取、回执或完成，替代保持原范围', async () => {
    const { activity, station, path, owner } = await room();
    const { invitations: [a, b, c, unclaimed] } = await service.json<{ invitations: Invitation[] }>(
      path + '/invitations', { count: 4 }, service.owner,
    );
    const alpha = await open(activity.id, await join(a, '虚构甲'));
    const beta = await open(activity.id, await join(b, '虚构乙'));
    const otherCookie = await join(c, '虚构丙');
    const other = await open(activity.id, otherCookie);
    const otherActivity = await service.activity('虚构其他活动', '演练');
    const outside = await service.station(otherActivity.id, '虚构外场岗');
    const outsideCookie = await outside.join();
    const outsideMember = await service.json<Session>('/api/session', undefined, outsideCookie);
    const text = '虚构甲乙核对专用器材';
    for (const invalid of [unclaimed.memberId, outsideMember.actorId]) {
      const rejected = await owner.submit(owner.message('publish', { memberIds: [a.memberId, invalid], text }));
      expect(rejected.code).toBe('INVALID_RECIPIENTS');
    }
    expect((await owner.snapshot()).tasks).toHaveLength(0);
    const publish = owner.message('publish', { memberIds: [b.memberId, a.memberId], text });
    const { commandId } = await owner.submit(publish);
    expect(commandId).toEqual(expect.any(String));
    expect(await owner.submit({ ...publish, payload: { text, memberIds: [a.memberId, b.memberId] } }))
      .toMatchObject({ ok: true, commandId });
    expect(await owner.submit({ ...publish, payload: { text, memberIds: [a.memberId] } }))
      .toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    expect((await alpha.snapshot()).tasks[0]).toMatchObject({ id: commandId, audience: 'members' });
    for (const type of ['ack', 'complete', 'resume', 'reportIssue']) {
      const payload = type === 'reportIssue' ? { commandId, note: '虚构说明' } : { commandId };
      expect(await other.submit(other.message(type, payload))).toMatchObject({ code: 'FORBIDDEN' });
    }
    expect(await alpha.submit(alpha.message('ack', { commandId }))).toMatchObject({ ok: true });
    expect((await owner.snapshot()).tasks[0].memberReceipts).toEqual(expect.arrayContaining([
      expect.objectContaining({ memberId: a.memberId, acknowledgedAt: expect.any(Number) }),
      expect.objectContaining({ memberId: b.memberId, acknowledgedAt: null }),
    ]));
    expect(await beta.submit(beta.message('ack', { commandId }))).toMatchObject({ ok: true });
    const replacement = '虚构验收改在西门';
    const revised = await owner.submit(owner.message('revise', { commandId, reason: '虚构换场', replacement }));
    expect(revised.ok).toBe(true);
    const tasks = (await owner.snapshot()).tasks;
    expect(tasks).toHaveLength(2);
    expect(tasks.find((task) => task.id === revised.commandId)).toMatchObject({
      stationId: station.id, audience: 'members', originalText: text,
    });
    expect(tasks.every((task) => task.memberReceipts?.length === 2)).toBe(true);
    expect((await beta.snapshot()).tasks.map((task) => task.text)).toContain(replacement);
    const base = '/api/activities/' + activity.id;
    const view = await service.json<Snapshot>(base + '/snapshot', undefined, otherCookie);
    const records = await service.json<BusinessEvent[]>(base + '/records', undefined, otherCookie);
    expect(view.tasks).toEqual([]);
    expect((await other.snapshot()).tasks).toEqual([]);
    for (const hidden of [text, replacement]) {
      expect(JSON.stringify([other.frames, view, records])).not.toContain(hidden);
    }
    const ordinary = await owner.submit(owner.message('publish', { stationId: station.id, text: '虚构全岗集合' }));
    expect((await other.snapshot()).tasks.map((task) => task.id)).toEqual([ordinary.commandId]);
  });

  it('跨岗点名各岗分别完成，换班后的新人不继承原收件资格', async () => {
    const { activity, station, path, owner } = await room();
    const guide = await service.station(activity.id, '虚构引导岗');
    const guideCookie = await guide.join();
    const guideMember = await service.json<Session>('/api/session', undefined, guideCookie);
    const guidePeer = await open(activity.id, guideCookie);
    const { invitations: [first] } = await service.json<{ invitations: Invitation[] }>(
      path + '/invitations', { count: 1 }, service.owner,
    );
    await join(first, '虚构小王');
    const publication = await owner.submit(owner.message('publish', {
      memberIds: [first.memberId, guideMember.actorId], text: '虚构两岗接应',
    }));
    expect(publication.ok).toBe(true);
    const commandId = publication.commandId!;
    const newcomer = await service.json<Invitation>(
      path + '/invitations/' + first.memberId + '/replace', {}, service.owner,
    );
    const newCookie = await join(newcomer, '虚构新同事');
    const substitute = await open(activity.id, newCookie);
    const change = await owner.submit(owner.message('revise', {
      commandId, reason: '虚构更新', replacement: '虚构调整接应时间',
    }));
    expect(change.ok).toBe(true);
    const next = change.commandId!;
    expect(await substitute.submit(substitute.message('ack', { commandId: next }))).toMatchObject({ code: 'FORBIDDEN' });
    const tasks = (await owner.snapshot()).tasks;
    expect(tasks.filter((t) => t.id === commandId)).toHaveLength(2);
    expect(tasks.find((t) => t.id === commandId && t.stationId === station.id)?.memberReceipts)
      .toEqual([expect.objectContaining({ memberId: first.memberId, replaced: true })]);
    expect(tasks.filter((t) => t.id === next).map((t) => t.stationId)).toEqual([guide.id]);
    expect(await guidePeer.submit(guidePeer.message('ack', { commandId: next }))).toMatchObject({ ok: true });
    expect(await guidePeer.submit(guidePeer.message('complete', { commandId: next }))).toMatchObject({ ok: true });
    await Promise.all(peers.map((peer) => peer.close()));
    await service.restart();
    const fresh = await open(activity.id, newCookie);
    expect((await fresh.snapshot()).tasks).toEqual([]);
    const completed = (await (await open(activity.id, guideCookie)).snapshot()).tasks.find((t) => t.id === next);
    expect(completed).toMatchObject({ state: 'COMPLETED', audience: 'members' });
  });

  it('同一网络下无效链接被限流后，一整批有效邀请仍可集中入场', async () => {
    const { path } = await room();
    const { invitations } = await service.json<{ invitations: Invitation[] }>(
      path + '/invitations', { count: 100 }, service.owner,
    );
    for (let index = 0; index < 20; index++) {
      expect((await service.http('/api/join', { token: 'unknown' })).status).toBe(403);
    }
    expect((await service.http('/api/join', { token: 'unknown' })).status).toBe(429);
    const members = await Promise.all(invitations.map((invite) =>
      service.json<Session>('/api/join', { token: token(invite), name: '虚构成员' }, ''),
    ));
    expect(new Set(members.map((member) => member.actorId))).toEqual(
      new Set(invitations.map((invite) => invite.memberId)),
    );
  });

  it('补发邀请连续输错称呼只限制本人链接，窗口结束后可重新加入', async () => {
    const { path } = await room();
    const { invitations: [first, other] } = await service.json<{ invitations: Invitation[] }>(
      path + '/invitations', { count: 2 }, service.owner,
    );
    await join(first, '虚构小何');
    const renewed = await service.json<Invitation>(
      path + '/invitations/' + first.memberId + '/renew', {}, service.owner,
    );
    const recover = (name: string) => service.http('/api/join', { token: token(renewed), name });
    for (let index = 0; index < 20; index++) {
      expect((await recover('虚构错误称呼')).status).toBe(409);
    }
    expect((await recover('虚构小何')).status).toBe(429);
    await join(other, '虚构小林');
    service.at(service.now() + 60000);
    expect((await recover('虚构小何')).status).toBe(200);
  });

  it('负责人复盘导出保留换班前的回执和已解决困难', async () => {
    const { activity, station, path, owner } = await room();
    const {
      invitations: [invite],
    } = await service.json<{ invitations: Invitation[] }>(
      path + '/invitations',
      { count: 1 },
      service.owner,
    );
    const cookie = await join(invite, '＠虚构老陈');
    const worker = await open(activity.id, cookie);
    const { commandId } = await owner.submit(
      owner.message('publish', { stationId: station.id, text: '虚构,"入口"' }),
    );
    for (const type of ['ack', 'reportIssue', 'resume', 'complete'] as const) {
      expect(
        (
          await worker.submit(
            worker.message(type, { commandId, ...(type === 'reportIssue' && { note: '虚构缺桌椅' }) }),
          )
        ).ok,
      ).toBe(true);
    }
    const url = '/api/activities/' + activity.id + '/recap.csv';
    expect((await service.http(url)).status).toBe(401);
    expect((await service.http(url, undefined, cookie)).status).toBe(403);
    const otherManager = await service.http('/api/register', {
      username: '虚构其他负责人',
      password: service.password,
    });
    const otherCookie = otherManager.headers.get('set-cookie')!.split(';')[0];
    expect((await service.http(url, undefined, otherCookie)).status).toBe(403);
    expect(
      (await service.http(path + '/invitations/' + invite.memberId + '/replace', {}, service.owner))
        .status,
    ).toBe(200);
    expect((await service.http(path + '/remove', {}, service.owner)).status).toBe(204);
    const successor = await service.station(activity.id, '虚构签到岗');
    const successorPath = '/api/activities/' + activity.id + '/stations/' + successor.id;
    expect((await service.http(successorPath + '/remove', {}, service.owner)).status).toBe(204);
    const other = await service.activity('虚构其他活动', '课程测试');
    await service.station(other.id, '虚构未参与岗位');
    const response = await service.http(url, undefined, service.owner);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const csv = await response.text();
    expect(csv).not.toContain('虚构未参与岗位');
    const rows = csv.trimEnd().split('\r\n');
    const original = rows.find((row) => row.endsWith('"' + station.id + '"'));
    const recreated = rows.find((row) => row.endsWith('"' + successor.id + '"'));
    expect(recreated).toContain('"虚构签到岗","已删除"');
    for (const field of [
      '"虚构签到岗","已删除"',
      '"1","0"',
      '虚构,""入口""',
      `"'＠虚构老陈"`,
      '已换下',
      '已完成',
      '虚构缺桌椅',
      new Date(service.now()).toISOString(),
    ])
      expect(original).toContain(field);
  });

  it('同岗两人同时确认和完成，各自收到成功结果，岗位只记首次回执', async () => {
    const { activity, station, path, owner } = await room();
    const { invitations } = await service.json<{ invitations: Invitation[] }>(
      path + '/invitations',
      { count: 2 },
      service.owner,
    );
    const names = ['虚构小林', '虚构小陈'];
    const workers = await Promise.all(
      invitations.map(async (invite, index) => open(activity.id, await join(invite, names[index]))),
    );
    const { commandId, ok } = await owner.submit(
      owner.message('publish', { stationId: station.id, text: '虚构现场清点' }),
    );
    expect(ok).toBe(true);
    const baseline = (await owner.snapshot()).throughSeq;
    async function submitBoth(type: 'ack' | 'complete') {
      const results = await Promise.all(
        workers.map((worker) => worker.submit(worker.message(type, { commandId }))),
      );
      expect(results).toMatchObject([
        { ok: true, commandId },
        { ok: true, commandId },
      ]);
    }

    const acknowledgedAt = service.now();
    await submitBoth('ack');
    const completedAt = acknowledgedAt + 1000;
    service.at(completedAt);
    await submitBoth('complete');
    service.at(completedAt + 1000);
    await submitBoth('ack');
    await submitBoth('complete');

    for (const peer of [owner, ...workers]) {
      const snapshot = await peer.snapshot();
      expect(snapshot.tasks).toMatchObject([
        { id: commandId, stationId: station.id, state: 'COMPLETED', acknowledgedAt, completedAt },
      ]);
      const events = snapshot.events.filter((event) => event.seq > baseline).reverse();
      expect(events.map((event) => event.type)).toEqual([
        'command.acknowledged',
        'command.memberAcknowledged',
        'command.completed',
      ]);
      expect(events.map((event) => event.serverTime)).toEqual([
        acknowledgedAt,
        acknowledgedAt,
        completedAt,
      ]);
      const expected = peer === owner ? invitations : [invitations[workers.indexOf(peer)]];
      expect(snapshot.tasks[0].memberReceipts).toHaveLength(expected.length);
      expect(snapshot.tasks[0].memberReceipts).toEqual(
        expect.arrayContaining(expected.map(({ memberId }) => ({ memberId, acknowledgedAt }))),
      );
      for (const event of events) {
        expect(event.payload).toMatchObject({ stationId: station.id, commandId });
        expect(event.payload.summary).toMatch(/虚构签到岗（虚构小[林陈]）/);
      }
    }
  });

  it('指令名册在发布时确定，撤回空位会移除，成员在岗位完成后仍可补签', async () => {
    const { activity, station, path, owner } = await room();
    const invite = async (count: number) =>
      (
        await service.json<{ invitations: Invitation[] }>(
          path + '/invitations',
          { count },
          service.owner,
        )
      ).invitations;
    const [first, second, withdrawn] = await invite(3);
    const firstWorker = await open(activity.id, await join(first, '虚构签到员甲'));
    const deadline = service.now() + 1000;
    const publish = owner.message('publish', {
      stationId: station.id,
      text: '虚构核对名册',
      ackDeadline: deadline,
    });
    const { commandId } = await owner.submit(publish);
    expect((await owner.snapshot()).tasks[0].memberReceipts).toHaveLength(3);
    expect(
      (await service.http(path + '/invitations/' + withdrawn.memberId + '/withdraw', {}, service.owner))
        .status,
    ).toBe(204);
    const [later] = await invite(1);
    const replacement = await open(activity.id, await join(later, '虚构后补人员'));
    expect((await replacement.snapshot()).tasks[0].memberReceipts).toEqual([]);
    expect(await owner.submit(publish)).toMatchObject({ ok: true, commandId });
    const firstTime = service.now();
    expect((await firstWorker.submit(firstWorker.message('ack', { commandId }))).ok).toBe(true);
    expect((await firstWorker.submit(firstWorker.message('complete', { commandId }))).ok).toBe(true);
    const memberRows = async () => (await owner.snapshot()).tasks[0].memberReceipts;
    expect(await memberRows()).toEqual(
      expect.arrayContaining([
        { memberId: first.memberId, acknowledgedAt: firstTime },
        { memberId: second.memberId, acknowledgedAt: null },
      ]),
    );
    expect(await memberRows()).toHaveLength(2);
    const secondCookie = await join(second, '虚构签到员乙');
    const secondWorker = await open(activity.id, secondCookie);
    service.at(deadline + 100);
    const supplement = secondWorker.message('ack', { commandId });
    expect((await secondWorker.submit(supplement)).ok).toBe(true);
    service.at(deadline + 200);
    expect((await secondWorker.submit(supplement)).ok).toBe(true);
    await service.restart();
    const restored = await (await open(activity.id, service.owner)).snapshot();
    expect(restored.tasks[0]).toMatchObject({
      id: commandId,
      state: 'COMPLETED',
      completedAt: firstTime,
      acknowledgedAt: firstTime,
      memberReceipts: expect.arrayContaining([
        { memberId: first.memberId, acknowledgedAt: firstTime },
        { memberId: second.memberId, acknowledgedAt: deadline + 100 },
      ]),
    });
    expect(restored.events.filter((event) => event.type === 'command.memberAcknowledged')).toHaveLength(
      1,
    );
  });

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

    const ready = workerA.message('ready', { readiness: 'READY' }, 'same-request-id');
    expect((await workerA.submit(ready)).ok).toBe(true);
    expect((await workerA.submit(ready)).ok).toBe(true);
    expect((await workerA.submit(workerA.message('arrive', {}))).ok).toBe(true);
    const oneArrived = await owner.snapshot();
    expect(oneArrived.stations[0].readiness).toBe('READY');
    expect(oneArrived.attendance).toEqual([{ stationId: station.id, invitedCount: 3, arrivedCount: 1 }]);
    expect(oneArrived.staff.find((member) => member.id === sessionB.actorId)?.arrivedAt).toBeNull();
    const readyB = workerB.message('ready', { readiness: 'READY' }, 'same-request-id');
    expect((await workerB.submit(readyB)).ok).toBe(true);
    const bothArrived = await owner.snapshot();
    expect(bothArrived.attendance).toEqual([
      { stationId: station.id, invitedCount: 3, arrivedCount: 2 },
    ]);
    expect(bothArrived.events.filter((event) => event.type === 'staff.arrived')).toHaveLength(2);
    expect(bothArrived.events.filter((event) => event.type === 'station.readiness')).toHaveLength(1);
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
    expect((await restoredWorker.submit(ready)).ok).toBe(true);
    expect(
      (await restoredOwner.snapshot()).events.filter((event) => event.type === 'staff.arrived'),
    ).toHaveLength(2);
    const renewed = await service.json<Invitation>(
      path + '/invitations/' + sessionA.actorId + '/renew',
      {},
      service.owner,
    );
    const wrongName = await service.http('/api/join', { token: token(renewed), name: '虚构另一人' }, b);
    expect(wrongName.status).toBe(409);
    expect(await wrongName.json()).toMatchObject({ code: 'MEMBER_NAME_MISMATCH' });
    expect((await restoredWorker.snapshot()).attendance).toEqual(bothArrived.attendance);
    expect((await service.json<Session>('/api/session', undefined, b)).actorId).toBe(sessionB.actorId);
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

  it('换人只替换一个在册名额，保留接班前的个人回执，重复操作不会增员', async () => {
    const { activity, station, path, owner } = await room();
    const { invitations } = await service.json<{ invitations: Invitation[] }>(
      path + '/invitations',
      { count: 2 },
      service.owner,
    );
    const [first, colleague] = invitations;
    const replace = (memberId: string, cookie: string) =>
      service.http(path + '/invitations/' + memberId + '/replace', {}, cookie);
    expect((await replace(first.memberId, service.owner)).status).toBe(409);
    const firstCookie = await join(first, '虚构小林');
    const worker = await open(activity.id, firstCookie);
    const colleagueCookie = await join(colleague, '虚构小陈');
    expect((await replace(first.memberId, colleagueCookie)).status).toBe(403);
    expect((await worker.submit(worker.message('arrive', {}))).ok).toBe(true);
    const publish = (text: string) =>
      owner.submit(owner.message('publish', { stationId: station.id, text }));
    const { commandId } = await publish('虚构交班前核对名册');
    const acknowledgedAt = service.now();
    expect((await worker.submit(worker.message('ack', { commandId }))).ok).toBe(true);
    const beforeShift = await publish('虚构交班前清点物料');
    const renewPath = path + '/invitations/' + first.memberId + '/renew';
    const oldInvite = await service.json<Invitation>(renewPath, {}, service.owner);
    const closed = new Promise<number>((resolve) => worker.socket.once('close', resolve));
    service.at(acknowledgedAt + 2000);
    const responses = await Promise.all([
      replace(first.memberId, service.owner),
      replace(first.memberId, service.owner),
    ]);
    expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
    expect(await responses.find((response) => !response.ok)!.json()).toMatchObject({
      code: 'MEMBER_REPLACED',
    });
    const invite: Invitation = await responses.find((response) => response.ok)!.json();
    expect(invite.memberId).not.toBe(first.memberId);
    expect(await closed).toBe(1008);
    expect((await service.http('/api/session', undefined, firstCookie)).status).toBe(401);
    expect((await service.http('/api/session', undefined, colleagueCookie)).status).toBe(200);
    expect((await service.http('/api/join', { token: token(oldInvite) })).status).toBe(403);
    expect((await service.http(renewPath, {}, service.owner)).ok).toBe(false);

    const view = await owner.snapshot();
    expect(view.attendance).toEqual([{ stationId: station.id, invitedCount: 2, arrivedCount: 0 }]);
    expect(view.staff.map((member) => member.id).sort()).toEqual(
      [colleague.memberId, invite.memberId].sort(),
    );
    const originalReceipt = { memberId: first.memberId, memberName: '虚构小林', replaced: true };
    expect(view.tasks.find((task) => task.id === commandId)?.memberReceipts).toContainEqual({
      ...originalReceipt,
      acknowledgedAt,
    });
    expect(view.tasks.find((task) => task.id === beforeShift.commandId)?.memberReceipts).toContainEqual({
      ...originalReceipt,
      acknowledgedAt: null,
    });
    const next = await open(activity.id, await join(invite, '虚构小周'));
    const nextView = await next.snapshot();
    expect(nextView.staff.find((member) => member.id === invite.memberId)?.arrivedAt).toBeNull();
    expect(nextView.tasks.every((task) => task.memberReceipts?.length === 0)).toBe(true);
    const afterShift = await publish('虚构接班后清点物料');
    expect((await next.submit(next.message('ack', { commandId: afterShift.commandId }))).ok).toBe(true);
    expect((await next.submit(next.message('arrive', {}))).ok).toBe(true);
    await service.restart();
    const restored = await (await open(activity.id, service.owner)).snapshot();
    expect(restored.attendance).toEqual([{ stationId: station.id, invitedCount: 2, arrivedCount: 1 }]);
    const latestReceipts = restored.tasks.find(
      (task) => task.id === afterShift.commandId,
    )?.memberReceipts;
    expect(latestReceipts).toHaveLength(2);
    expect(latestReceipts).toEqual(
      expect.arrayContaining([
        { memberId: invite.memberId, acknowledgedAt: service.now() },
        { memberId: colleague.memberId, acknowledgedAt: null },
      ]),
    );
    expect(restored.tasks.find((task) => task.id === commandId)?.memberReceipts).toContainEqual({
      ...originalReceipt,
      acknowledgedAt,
    });
  });

  it('仅负责人能撤回，扫码加入与撤回同时发生时只保留先完成的结果', async () => {
    const { station, path, owner } = await room();
    const { invitations } = await service.json<{ invitations: Invitation[] }>(
      path + '/invitations',
      { count: 2 },
      service.owner,
    );
    const [claimed, openSlot] = invitations;
    const worker = await join(claimed, '虚构小陈');
    const withdraw = (memberId: string, cookie: string) =>
      service.http(path + '/invitations/' + memberId + '/withdraw', {}, cookie);
    expect((await withdraw(openSlot.memberId, worker)).status).toBe(403);
    expect((await withdraw(claimed.memberId, service.owner)).status).toBe(409);
    const [withdrawal, admission] = await Promise.all([
      withdraw(openSlot.memberId, service.owner),
      service.http('/api/join', { token: token(openSlot), name: '虚构小周' }),
    ]);
    const expectedMembers = admission.ok ? 2 : 1;
    expect([withdrawal.status, admission.status]).toEqual(admission.ok ? [409, 200] : [204, 403]);
    const view = await owner.snapshot();
    expect(view.staff).toHaveLength(expectedMembers);
    expect(view.staff.every((member) => member.hasJoined)).toBe(true);
    expect(view.attendance).toEqual([
      { stationId: station.id, invitedCount: expectedMembers, arrivedCount: 0 },
    ]);
    expect(view.events.filter((event) => event.type === 'staff.invitation_withdrawn')).toHaveLength(
      admission.ok ? 0 : 1,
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
        path + '/invitations/' + invitation.memberId + '/replace',
        {},
        service.owner,
        'https://unrelated.example',
      ],
      [
        `/api/activities/${otherActivity.id}/stations/${station.id}/invitations/${invitation.memberId}/replace`,
        {},
        service.owner,
        service.origin,
      ],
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

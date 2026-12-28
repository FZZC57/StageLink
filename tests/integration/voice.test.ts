import { once } from 'node:events';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import type { VoiceState } from '@stagelink/contracts';
import { Peer } from '../fixtures/peer.js';
import { startService, type TestService } from '../fixtures/service.js';

describe('虚构活动的岗位语音对讲', () => {
  let service: TestService;
  let sockets: WebSocket[];

  beforeEach(async () => {
    sockets = [];
    service = await startService();
  });

  afterEach(async () => {
    for (const socket of sockets) {
      if (socket.readyState !== WebSocket.CLOSED) socket.terminate();
    }
    await service.close();
  });

  async function open(
    activityId: string,
    stationId: string,
    role: 'station' | 'manager',
    cookie: string,
    origin = service.origin,
  ) {
    const url = new URL('/ws/voice', service.origin);
    url.protocol = 'ws:';
    url.search = new URLSearchParams({ activityId, stationId, role, calls: '1' }).toString();
    const socket = new WebSocket(url, { origin, headers: { cookie } });
    sockets.push(socket);
    const audio: Buffer[] = [];
    const errors: string[] = [];
    const peer = {
      socket,
      audio,
      errors,
      state: null as VoiceState | null,
      control(type: 'talk' | 'release' | 'invite' | 'accept' | 'end', fields: { callId?: string; participant?: string } = {}) {
        socket.send(JSON.stringify({ type, ...fields }));
      },
    };
    socket.on('message', (raw, binary) => {
      if (binary) {
        audio.push(Buffer.from(raw as Buffer));
        return;
      }
      const frame = JSON.parse(raw.toString());
      if (frame.type === 'state') peer.state = frame;
      if (frame.type === 'error') errors.push(frame.message);
    });
    await once(socket, 'open');
    await expect.poll(() => peer.state).not.toBeNull();
    return peer;
  }

  it('虚构岗位内应邀双人对讲与其余人的频道隔离，挂断后的旧发言请求不会转为广播', async () => {
    const activity = await service.activity('虚构双人对讲', '测试');
    const station = await service.station(activity.id, '虚构服务台');
    const owner = await open(activity.id, station.id, 'manager', service.owner);
    const first = await open(activity.id, station.id, 'station', await station.join());
    async function colleague(name: string) {
      const invite = await service.json<{ url: string }>(
        '/api/activities/' + activity.id + '/stations/' + station.id + '/invite', {}, service.owner,
      );
      const token = new URLSearchParams(new URL(invite.url).hash.slice(1)).get('token');
      const response = await service.http('/api/join', { token, name });
      return open(activity.id, station.id, 'station', response.headers.get('set-cookie')!.split(';')[0]);
    }
    const second = await colleague('虚构同事乙');
    const third = await colleague('虚构同事丙');
    await expect.poll(() => first.state?.contacts?.length).toBe(3);
    const target = first.state!.contacts!.find((p) => p.name === '虚构同事乙')!.participant;
    first.control('invite', { participant: target });
    await expect.poll(() => second.state?.call?.phase).toBe('incoming');
    second.control('end', { callId: second.state!.call!.id });
    await expect.poll(() => first.state?.call).toBeNull();

    first.control('invite', { participant: target });
    await expect.poll(() => second.state?.call?.phase).toBe('incoming');
    const callId = second.state!.call!.id;
    owner.control('accept', { callId });
    first.control('talk');
    await expect.poll(() => first.errors).toContain('请先处理当前对讲邀请。');
    expect(first.state?.call?.phase).toBe('outgoing');
    second.control('accept', { callId });
    await expect.poll(() => first.state?.call?.phase).toBe('active');
    expect(first.state?.call?.participant).toBe(target);
    await expect.poll(() => third.state?.listeners).toBe(2);
    first.control('talk', { callId });
    owner.control('talk');
    await expect.poll(() => first.state?.selfSpeaking && owner.state?.selfSpeaking).toBe(true);
    await expect.poll(() => first.state?.speakerParticipant).toBe(second.state?.call?.participant);
    const privateAudio = Buffer.alloc(1280, 0x11);
    const publicAudio = Buffer.alloc(1280, 0x22);
    first.socket.send(privateAudio);
    owner.socket.send(publicAudio);
    await expect.poll(() => [second.audio, third.audio]).toEqual([[privateAudio], [publicAudio]]);
    expect(first.audio).toEqual([]);
    expect(owner.audio).toEqual([]);

    second.socket.terminate();
    await expect.poll(() => first.state?.call).toBeNull();
    owner.control('release');
    await expect.poll(() => first.state?.speaker).toBeNull();
    first.control('talk', { callId });
    first.socket.send(privateAudio);
    // 同一连接的下个合法请求作为顺序屏障，确保旧请求和音频都已被服务端处理。
    first.control('talk');
    await expect.poll(() => first.state?.selfSpeaking).toBe(true);
    first.socket.send(publicAudio);
    await expect.poll(() => [owner.audio, third.audio]).toEqual([[publicAudio], [publicAudio, publicAudio]]);
  });

  it('成员移出后收回话筒，同岗成员收到退员事件并继续收听', async () => {
    const activity = await service.activity('虚构赛场退员', '虚构测试');
    const station = await service.station(activity.id, '虚构裁判岗');
    const path = '/api/activities/' + activity.id + '/stations/' + station.id;
    const firstCookie = await station.join();
    const first = await service.json<{ actorId: string }>('/api/session', undefined, firstCookie);
    const nextInvite = await service.json<{ url: string }>(path + '/invite', {}, service.owner);
    const token = new URLSearchParams(new URL(nextInvite.url).hash.slice(1)).get('token');
    const joined = await service.http('/api/join', { token, name: '虚构裁判乙' });
    const nextCookie = joined.headers.get('set-cookie')!.split(';')[0];
    const colleague = await open(activity.id, station.id, 'station', nextCookie);
    const speaker = await open(activity.id, station.id, 'station', firstCookie);
    const watcher = await Peer.connect(service, activity.id, nextCookie);
    try {
      speaker.control('talk');
      await expect.poll(() => speaker.state?.selfSpeaking).toBe(true);
      const closed = once(speaker.socket, 'close');
      const removed = await service.http(path + '/invitations/' + first.actorId + '/retire', {}, service.owner);
      expect(removed.status).toBe(204);
      expect((await closed)[0]).toBe(1008);
      await expect.poll(() => colleague.state).toMatchObject({ listeners: 1, speaker: null });
      await watcher.wait((frame) => frame.event?.type === 'staff.retired');
      expect((await watcher.snapshot()).staff).toHaveLength(1);
    } finally {
      await watcher.close();
    }
  });

  it('同一虚构人员的收听页都能应邀，关掉一个页面仍可接听且只有接听页收到私聊音频', async () => {
    const activity = await service.activity('虚构多页接听', '测试');
    const station = await service.station(activity.id, '虚构签到岗');
    const caller = await open(activity.id, station.id, 'manager', service.owner);
    const cookie = await station.join();
    const firstTab = await open(activity.id, station.id, 'station', cookie);
    const answerTab = await open(activity.id, station.id, 'station', cookie);
    const standby = await open(activity.id, station.id, 'station', cookie);
    await expect.poll(() => caller.state?.contacts).toHaveLength(1);
    caller.control('invite', { participant: caller.state!.contacts![0].participant });
    await expect.poll(() => [firstTab, answerTab, standby].map((p) => p.state?.call?.phase))
      .toEqual(['incoming', 'incoming', 'incoming']);
    const callId = answerTab.state!.call!.id;
    firstTab.socket.close();
    await once(firstTab.socket, 'close');
    answerTab.control('accept', { callId });
    await expect.poll(() => caller.state?.call?.phase).toBe('active');
    await expect.poll(() => standby.state?.call).toBeNull();
    standby.control('accept', { callId });
    caller.control('talk', { callId });
    await expect.poll(() => caller.state?.selfSpeaking).toBe(true);
    const audio = Buffer.alloc(1280, 0x55);
    caller.socket.send(audio);
    await expect.poll(() => answerTab.audio).toEqual([audio]);
    expect(standby.audio).toEqual([]);
    expect(standby.state?.speaker).toBeNull();
  });

  it.each([
    { size: 1279, frames: 1, code: 1003, reason: 'invalid PCM frame' },
    { size: 1280, frames: 41, code: 1008, reason: 'audio rate' },
  ])('虚构岗位语音：$size 字节 × $frames 帧被关闭时，任务连接仍可收发', async ({
    size, frames, code, reason,
  }) => {
    const activity = await service.activity('虚构语音异常演练', '测试');
    const station = await service.station(activity.id, '虚构主持岗');
    const cookie = await station.join();
    const tasks = await Peer.connect(service, activity.id, cookie);
    try {
      const listener = await open(activity.id, station.id, 'manager', service.owner);
      const speaker = await open(activity.id, station.id, 'station', cookie);
      const closed = once(speaker.socket, 'close');
      speaker.control('talk');
      for (let i = 0; i < frames; i++) speaker.socket.send(Buffer.alloc(size));
      const [status, message] = await closed;
      expect([status, message.toString()]).toEqual([code, reason]);
      await expect.poll(() => listener.state?.listeners).toBe(1);
      expect(listener.audio).toHaveLength(frames - 1);
      expect((await tasks.submit(tasks.message('arrive', {}))).ok).toBe(true);
      expect((await tasks.snapshot()).staff[0].arrivedAt).toBe(service.now());
    } finally {
      await tasks.close();
    }
  });

  it('校验会话、来源、活动负责人及岗位归属', async () => {
    const first = await service.activity('虚构迎新', '测试');
    const second = await service.activity('虚构赛场', '测试');
    const reception = await service.station(first.id, '虚构接待');
    const checkIn = await service.station(first.id, '虚构签到');
    const referee = await service.station(second.id, '虚构裁判');
    const worker = await reception.join();
    const registered = await service.http('/api/register', {
      username: '虚构另一位负责人',
      password: service.password,
    });
    expect(registered.status).toBe(201);
    const otherOwner = registered.headers.get('set-cookie')!.split(';')[0];

    await expect(open(first.id, reception.id, 'manager', '')).rejects.toThrow(/401/);
    await expect(open(first.id, reception.id, 'manager', otherOwner)).rejects.toThrow(/403/);
    await expect(open(first.id, checkIn.id, 'station', worker)).rejects.toThrow(/403/);
    await expect(open(second.id, referee.id, 'station', worker)).rejects.toThrow(/403/);
    await expect(open(second.id, reception.id, 'manager', service.owner)).rejects.toThrow(/40[34]/);
    await expect(
      open(first.id, reception.id, 'station', worker, 'https://example.invalid'),
    ).rejects.toThrow(/403/);
  });

  it('同岗轮流发言、释放或断开后可换人，音频仅转发给同岗的其他终端', async () => {
    const activity = await service.activity('虚构现场对讲', '测试');
    const first = await service.station(activity.id, '虚构接待');
    const second = await service.station(activity.id, '虚构引导');
    const owner = await open(activity.id, first.id, 'manager', service.owner);
    const worker = await open(activity.id, first.id, 'station', await first.join());
    const guide = await open(activity.id, second.id, 'station', await second.join());
    await expect.poll(() => owner.state?.listeners).toBe(2);

    owner.control('talk');
    await expect.poll(() => owner.state?.selfSpeaking).toBe(true);
    await expect.poll(() => worker.state?.speaker).toEqual(expect.any(String));
    worker.control('talk');
    await expect.poll(() => worker.errors.length).toBe(1);
    expect(worker.state?.selfSpeaking).toBe(false);
    const firstAudio = Buffer.alloc(1280, 0x1a);
    owner.socket.send(firstAudio);
    await expect.poll(() => worker.audio).toEqual([firstAudio]);
    owner.control('release');
    await expect.poll(() => worker.state?.speaker).toBeNull();
    worker.control('talk');
    await expect.poll(() => worker.state?.selfSpeaking).toBe(true);
    const reply = Buffer.alloc(1280, 0x2b);
    worker.socket.send(reply);
    await expect.poll(() => owner.audio).toEqual([reply]);
    worker.socket.terminate();
    await expect.poll(() => owner.state).toMatchObject({ listeners: 1, speaker: null });
    owner.control('talk');
    await expect.poll(() => owner.errors).toContain('请等其他成员加入后再发言。');
    expect(owner.state?.selfSpeaking).toBe(false);
    expect(guide.state).toMatchObject({ listeners: 1, speaker: null });
    expect(guide.audio).toEqual([]);
  });

  it('同一人多开只计一人，保留其他听众的连接并在最后一位听众离开时停止讲话', async () => {
    const activity = await service.activity('虚构多设备对讲', '测试');
    const station = await service.station(activity.id, '虚构签到');
    const owner = await open(activity.id, station.id, 'manager', service.owner);
    const secondLogin = await service.http('/api/login', {
      username: service.username,
      password: service.password,
    });
    const ownerCookie = secondLogin.headers.get('set-cookie')!.split(';')[0];
    const ownerTab = await open(activity.id, station.id, 'manager', ownerCookie);
    expect(ownerTab.state?.listeners).toBe(1);
    owner.control('talk');
    await expect.poll(() => owner.errors).toContain('请等其他成员加入后再发言。');
    expect(owner.state?.selfSpeaking).toBe(false);

    const workerCookie = await station.join();
    const worker = await open(activity.id, station.id, 'station', workerCookie);
    const workerTab = await open(activity.id, station.id, 'station', workerCookie);
    expect(workerTab.state?.listeners).toBe(2);
    owner.control('talk');
    await expect.poll(() => owner.state?.selfSpeaking).toBe(true);
    ownerTab.control('release');
    const audio = Buffer.alloc(1280, 0x33);
    owner.socket.send(audio);
    await expect.poll(() => [worker.audio, workerTab.audio]).toEqual([[audio], [audio]]);
    expect(ownerTab.audio).toEqual([]);

    workerTab.socket.close();
    await once(workerTab.socket, 'close');
    owner.socket.send(audio);
    await expect.poll(() => worker.audio).toHaveLength(2);
    expect(owner.state).toMatchObject({ listeners: 2, selfSpeaking: true });
    worker.socket.close();
    await expect.poll(() => owner.state).toMatchObject({
      listeners: 1,
      speaker: null,
      selfSpeaking: false,
    });
    expect(ownerTab.audio).toEqual([]);
  });

  it.each(['退出', '被更换'])('成员%s后不能继续收听同岗音频', async (reason) => {
    const activity = await service.activity('虚构会话退出', '测试');
    const station = await service.station(activity.id, '虚构服务台');
    const workerCookie = await station.join();
    const owner = await open(activity.id, station.id, 'manager', service.owner);
    const listener = await open(activity.id, station.id, 'station', workerCookie);
    owner.control('talk');
    await expect.poll(() => owner.state?.selfSpeaking).toBe(true);
    const before = Buffer.alloc(1280, 0x11);
    owner.socket.send(before);
    await expect.poll(() => listener.audio).toEqual([before]);
    if (reason === '退出') {
      expect((await service.http('/api/logout?role=station', {}, workerCookie)).ok).toBe(true);
    } else {
      const { actorId } = await service.json<{ actorId: string }>('/api/session', undefined, workerCookie);
      const invitations = '/api/activities/' + activity.id + '/stations/' + station.id + '/invitations';
      expect((await service.http(invitations + '/' + actorId + '/replace', {}, service.owner)).ok).toBe(true);
    }
    owner.socket.send(Buffer.alloc(1280, 0x22));
    await expect.poll(() => listener.socket.readyState).toBe(WebSocket.CLOSED);
    expect(listener.audio).toEqual([before]);
    await expect.poll(() => owner.state?.listeners).toBe(1);
  });
});

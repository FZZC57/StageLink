import { once } from 'node:events';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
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
    url.search = new URLSearchParams({ activityId, stationId, role }).toString();
    const socket = new WebSocket(url, { origin, headers: { cookie } });
    sockets.push(socket);
    const audio: Buffer[] = [];
    const errors: string[] = [];
    const peer = {
      socket,
      audio,
      errors,
      state: null as null | { listeners: number; speaker: string | null; selfSpeaking: boolean },
      control(type: 'talk' | 'release') {
        socket.send(JSON.stringify({ type }));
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

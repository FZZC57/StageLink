import { once } from 'node:events';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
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
    await expect.poll(() => owner.state?.selfSpeaking).toBe(true);
    expect(guide.state).toMatchObject({ listeners: 1, speaker: null });
    expect(guide.audio).toEqual([]);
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

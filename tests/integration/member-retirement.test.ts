import { expect, it } from 'vitest';
import type { Snapshot } from '@stagelink/contracts';
import { startService } from '../fixtures/service.js';

it('移出仅影响指定成员，重复请求和过时的换班操作不会再改变编制', async () => {
  const service = await startService();
  try {
    const activity = await service.activity('虚构退员验收', '虚构测试');
    const station = await service.station(activity.id, '虚构引导岗');
    const base = '/api/activities/' + activity.id;
    const path = base + '/stations/' + station.id + '/invitations';
    const snapshot = () => service.json<Snapshot>(base + '/snapshot', undefined, service.owner);
    const [{ id: first }] = (await snapshot()).staff;
    const update = (memberId: string, action: string, cookie = service.owner) =>
      service.http(path + '/' + memberId + '/' + action, {}, cookie);
    expect((await update(first, 'retire')).status).toBe(409);
    const firstCookie = await station.join();
    expect((await update(first, 'retire', firstCookie)).status).toBe(403);
    const unauthorized = await service.http('/api/register', { username: '虚构其他负责人', password: service.password });
    expect((await update(first, 'retire', unauthorized.headers.get('set-cookie')!.split(';')[0])).status).toBe(403);
    const second = await (await update(first, 'replace')).json() as { memberId: string; url: string };
    expect((await update(first, 'retire')).status).toBe(409);
    expect((await snapshot()).staff.map((m) => m.id)).toEqual([second.memberId]);
    const token = (url: string) => new URLSearchParams(new URL(url).hash.slice(1)).get('token');
    const joined = await service.http('/api/join', { token: token(second.url), name: '虚构成员乙' });
    expect(joined.status).toBe(200);
    const cookie = joined.headers.get('set-cookie')!.split(';')[0];
    const renewed = await (await update(second.memberId, 'renew')).json() as { url: string };
    const responses = await Promise.all([update(second.memberId, 'retire'), update(second.memberId, 'retire')]);
    expect(responses.map((response) => response.status)).toEqual([204, 204]);
    expect((await service.http('/api/session', undefined, cookie)).status).toBe(401);
    expect((await service.http('/api/join', { token: token(renewed.url), name: '虚构成员乙' })).status).toBe(403);
    expect((await update(second.memberId, 'renew')).status).toBe(403);
    expect((await update(second.memberId, 'replace')).status).toBe(409);
    await service.restart();
    const view = await snapshot();
    expect(view.staff).toEqual([]);
    expect(view.attendance).toEqual([{ stationId: station.id, invitedCount: 0, arrivedCount: 0 }]);
    expect(view.events.filter((event) => event.type === 'staff.retired')).toHaveLength(1);
  } finally {
    await service.close();
  }
});

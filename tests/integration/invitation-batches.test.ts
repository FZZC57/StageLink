import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import type { Snapshot } from '@stagelink/contracts';
import { startService } from '../fixtures/service.js';

type Batch = { invitations: { memberId: string; url: string; expiresAt: number }[] };

it('虚构岗位的同一批次并发重试、重启后重试均不增加名额，旧链接失效后不再返回', async () => {
  const service = await startService();
  try {
    const activity = await service.activity('虚构邀请恢复', '演练');
    const room = '/api/activities/' + activity.id;
    const station = await service.json<{ id: string }>(room + '/stations', { name: '虚构引导岗' }, service.owner);
    const path = room + '/stations/' + station.id + '/invitations';
    const original = { count: 4, requestId: randomUUID() };
    const send = () => service.json<Batch>(path, original, service.owner);
    const [first, concurrent] = await Promise.all([send(), send()]);
    expect(first.invitations).toHaveLength(4);
    expect(concurrent).toEqual(first);
    await service.restart();
    expect((await service.http(path, original)).status).toBe(401);
    const other = await service.http('/api/register', { username: '虚构其他负责人', password: service.password });
    const otherCookie = other.headers.get('set-cookie')!.split(';')[0];
    expect((await service.http(path, original, otherCookie)).status).toBe(403);
    const renewedSession = await service.http('/api/login', { username: service.username, password: service.password });
    const ownerCookie = renewedSession.headers.get('set-cookie')!.split(';')[0];
    expect(await service.json<Batch>(path, original, ownerCookie)).toEqual(first);
    expect((await service.http(path, { ...original, count: 2 }, service.owner)).status).toBe(409);
    const snapshot = await service.json<Snapshot>(room + '/snapshot', undefined, service.owner);
    expect(snapshot.attendance[0].invitedCount).toBe(4);
    expect(snapshot.events.filter((event) => event.type === 'staff.invited')).toHaveLength(1);

    const [used, renewed, withdrawn, active] = first.invitations;
    const token = new URLSearchParams(new URL(used.url).hash.slice(1)).get('token');
    const joined = await service.http('/api/join', { token, name: '虚构林同学' });
    expect(joined.status).toBe(200);
    const worker = joined.headers.get('set-cookie')!.split(';')[0];
    expect((await service.http(path, original, worker)).status).toBe(403);
    expect((await service.http(path + '/' + renewed.memberId + '/renew', {}, service.owner)).status).toBe(200);
    expect((await service.http(path + '/' + withdrawn.memberId + '/withdraw', {}, service.owner)).status).toBe(204);
    expect((await send()).invitations).toEqual([active]);
    service.at(active.expiresAt);
    expect((await send()).invitations).toEqual([]);
    const another = await service.json<Batch>(path, { count: 4, requestId: randomUUID() }, service.owner);
    expect(another.invitations).toHaveLength(4);
    expect(another.invitations[0].memberId).not.toEqual(first.invitations[0].memberId);
  } finally {
    await service.close();
  }
});

import { expect, test } from '@playwright/test';
import { startService } from '../fixtures/service.js';

test('负责人移出已到岗成员，新指令和应到人数更新，原回执可查', async ({ browser, page: manager }) => {
  const service = await startService();
  const phone = await browser.newContext();
  try {
    const activity = await service.activity('虚构减员演练', '虚构测试');
    const station = await service.station(activity.id, '虚构裁判岗');
    const member = await phone.newPage();
    await member.goto(station.url);
    await member.getByLabel('姓名或称呼').fill('虚构裁判甲');
    await member.getByRole('button', { name: '加入岗位' }).click();
    await member.getByRole('button', { name: '已准备，确认到岗' }).click();
    await manager.goto(service.origin + '/?activity=' + activity.id);
    await manager.getByLabel('用户名').fill(service.username);
    await manager.getByLabel('密码').fill(service.password);
    await manager.getByRole('button', { name: '登录工作台' }).click();
    await expect(manager.locator('.station-row')).toContainText('到岗 1 / 1 人');
    await manager.getByLabel('指令内容').fill('虚构核对赛道');
    await manager.getByRole('button', { name: '发布指令' }).click();
    await member.getByRole('button', { name: '确认收到' }).click();
    await expect(member.locator('.personal-receipt')).toContainText('本人已回执');
    await manager.getByLabel('指令内容').fill('虚构清点器材');
    await manager.getByRole('button', { name: '发布指令' }).click();
    await expect(member.getByText('虚构清点器材')).toBeVisible();
    await manager.getByRole('button', { name: '岗位与邀请' }).click();
    const roster = manager.locator('.invite-row');
    await roster.getByRole('button', { name: '移出成员', exact: true }).click();
    await roster.getByRole('button', { name: '保留成员' }).click();
    await expect(roster).toContainText('到岗 1 / 1 人');
    await roster.getByRole('button', { name: '移出成员', exact: true }).click();
    await roster.getByRole('button', { name: '确认移出成员' }).click();
    await expect(roster).toContainText('到岗 0 / 0 人');
    await expect(member.getByRole('heading', { name: '加入执行岗位' })).toBeVisible();
    await manager.getByRole('button', { name: '现场总览' }).click();
    await manager.getByRole('button', { name: '查看虚构裁判岗详情' }).click();
    const confirmed = manager.locator('.task').filter({ hasText: '虚构核对赛道' });
    await expect(confirmed.getByLabel('已回执人员')).toContainText('虚构裁判甲 · 已移出');
    const pending = manager.locator('.task').filter({ hasText: '虚构清点器材' });
    await expect(pending.getByLabel('移出前未回执人员')).toContainText('虚构裁判甲');
    await expect(pending.getByLabel('未回执人员', { exact: true })).toHaveCount(0);
    await manager.getByLabel('指令内容').fill('虚构退员后任务');
    await manager.getByRole('button', { name: '发布指令' }).click();
    await expect(manager.locator('.task').filter({ hasText: '虚构退员后任务' })).toContainText('没有应回执成员');
    const csv = await service.http('/api/activities/' + activity.id + '/recap.csv', undefined, service.owner);
    expect(await csv.text()).toContain('"虚构裁判甲","已移出"');
  } finally {
    await phone.close();
    await service.close();
  }
});

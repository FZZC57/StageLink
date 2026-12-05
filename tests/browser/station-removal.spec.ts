import { expect, test } from '@playwright/test';
import { startService } from '../fixtures/service.js';

test('删除岗位后收回成员入口和发令目标，按原岗位可查历史回执', async ({ browser, page: manager }) => {
  const service = await startService();
  const phone = await browser.newContext();
  const settings = await manager.context().newPage();
  try {
    const activity = await service.activity('虚构校园运动会', '课程测试');
    const guide = await service.station(activity.id, '虚构赛道引导');
    const crew = await service.station(activity.id, '虚构场务');
    const worker = await phone.newPage();
    const joined = await phone.request.post(service.origin + '/api/join?role=station', {
      headers: { origin: service.origin },
      data: { token: guide.token, name: '虚构小张' },
    });
    expect(joined.status()).toBe(200);
    await worker.goto(service.origin + '/station');
    await worker.getByRole('button', { name: '确认本人到岗' }).click();

    const room = service.origin + '/?activity=' + activity.id;
    await manager.goto(room);
    await manager.getByLabel('用户名').fill(service.username);
    await manager.getByLabel('密码').fill(service.password);
    await manager.getByRole('button', { name: '登录工作台' }).click();
    const target = manager.getByRole('combobox', { name: /目标岗位/ });
    await target.selectOption(guide.id);
    const text = manager.getByLabel('指令内容');
    const publish = manager.getByRole('button', { name: '发布指令' });
    await text.fill('核对虚构赛道标志');
    await publish.click();
    await worker.getByRole('button', { name: '确认收到' }).click();
    await expect(worker.locator('.personal-receipt')).toContainText('本人已回执');
    await expect(text).toHaveValue('');
    await text.fill('虚构待发指令');
    await manager.getByRole('button', { name: '多岗位', exact: true }).click();
    await manager.getByRole('checkbox', { name: '虚构赛道引导' }).check();
    const allStaff = manager.getByRole('group', { name: '工作人员到岗' });
    await expect(allStaff).toContainText('已到 1 / 应到 2 人');

    await settings.goto(room + '&view=stations');
    const row = settings.locator('.invite-row[data-station-id="' + guide.id + '"]');
    await row.getByRole('button', { name: '删除岗位', exact: true }).click();
    await expect(row.getByText(/邀请链接失效/)).toBeVisible();
    await row.getByRole('button', { name: '取消删除' }).click();
    await expect(row.getByRole('button', { name: '确认删除岗位' })).toHaveCount(0);
    await expect(row).toContainText('到岗 1 / 1 人');
    await row.getByRole('button', { name: '删除岗位', exact: true }).click();
    await row.getByRole('button', { name: '确认删除岗位' }).click();
    await expect(row).toHaveCount(0);
    await expect(settings.getByText('已删除「虚构赛道引导」。')).toBeVisible();
    await expect(worker.locator('.personal-attendance')).toHaveCount(0);
    await expect(manager.getByRole('checkbox', { name: '虚构赛道引导' })).toHaveCount(0);
    await expect(allStaff).toContainText('已到 0 / 应到 1 人');
    await expect(manager.getByText('已选 0 个岗位')).toBeVisible();
    await expect(publish).toBeDisabled();
    await manager.getByRole('button', { name: '单岗位', exact: true }).click();
    await expect(target).toHaveValue('');
    await expect(publish).toBeDisabled();
    await expect(text).toHaveValue('虚构待发指令');
    await target.selectOption(crew.id);
    await expect(publish).toBeEnabled();

    await manager.getByRole('button', { name: '岗位对讲', exact: true }).click();
    const channel = manager.getByLabel('对讲岗位');
    await expect(channel).toHaveValue(crew.id);
    await expect(channel.getByRole('option', { name: '虚构赛道引导' })).toHaveCount(0);
    await settings.getByLabel('岗位名称').fill('虚构赛道引导');
    await settings.getByRole('button', { name: '添加岗位' }).click();
    await expect(settings.getByText('已添加「虚构赛道引导」')).toBeVisible();
    await settings.getByRole('button', { name: '执行记录' }).click();
    const filter = settings.getByLabel('筛选岗位');
    await expect(filter.getByRole('option', { name: '虚构赛道引导', exact: true })).toHaveCount(1);
    await filter.selectOption({ label: '虚构赛道引导（已删除）' });
    const history = settings.locator('.task').filter({ hasText: '核对虚构赛道标志' });
    await expect(history.getByLabel('已回执人员')).toContainText('虚构小张');
    await expect(settings.locator('.records')).toContainText('虚构赛道引导（已删除）');
  } finally {
    await Promise.all([phone.close(), settings.close(), manager.close()]);
    await service.close();
  }
});

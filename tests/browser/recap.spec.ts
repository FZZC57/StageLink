import { expect, test } from '@playwright/test';
import { startService } from '../fixtures/service.js';

test('现场改令后岗位收到新安排，负责人可以下载复盘表', async ({ page, browser }) => {
  const service = await startService();
  const worker = await browser.newPage();
  try {
    const activity = await service.activity('虚构改令演练', '课程');
    const station = await service.station(activity.id, '签到岗');
    await worker.goto(station.url);
    await worker.getByLabel('姓名或称呼').fill('虚构成员');
    await worker.getByRole('button', { name: '加入岗位' }).click();
    await page.goto(service.origin + '/?activity=' + activity.id);
    await page.getByLabel('用户名').fill(service.username);
    await page.getByLabel('密码').fill(service.password);
    await page.getByRole('button', { name: '登录工作台' }).click();
    await page.getByLabel('指令内容').fill('东门签到');
    await page.getByRole('button', { name: '发布指令' }).click();
    await worker.getByRole('button', { name: '确认收到' }).click();
    await page.getByText('取消或替代指令', { exact: true }).click();
    await page.getByRole('combobox', { name: /^原指令/ }).selectOption({ index: 1 });
    await page.getByLabel('取消原因').fill('东门维修');
    await page.getByLabel('替代指令（留空仅取消）').fill('西门签到');
    await page.getByRole('button', { name: '确认更改' }).click();
    const old = worker
      .locator('.task')
      .filter({ has: worker.getByRole('heading', { name: '东门签到' }) });
    await expect(old).toContainText('已取消');
    await expect(old).toContainText('东门维修');
    await expect(old).toContainText('本人已回执');
    const next = worker
      .locator('.task')
      .filter({ has: worker.getByRole('heading', { name: '西门签到' }) });
    await expect(next).toContainText('待确认');
    await next.getByRole('button', { name: '确认收到' }).click();
    await expect(next).toContainText('本人已回执');
    const command = page.getByRole('combobox', { name: /^原指令/ });
    await expect(command).toHaveValue('');
    await expect(page.getByLabel('取消原因')).toHaveValue('');
    await expect(page.getByLabel('替代指令（留空仅取消）')).toHaveValue('');
    await command.selectOption({ index: 1 });
    await page.getByLabel('取消原因').fill('活动结束');
    await page.getByRole('button', { name: '确认更改' }).click();
    await expect(next).toContainText('已取消');
    await expect(next).toContainText('活动结束');
    await expect(worker.locator('.task')).toHaveCount(2);
    await page.getByRole('button', { name: '执行记录' }).click();
    const download = page.waitForEvent('download');
    await page.getByRole('link', { name: '导出活动复盘 CSV' }).click();
    expect((await download).suggestedFilename()).toBe('stagelink-recap.csv');
  } finally {
    await worker.close();
    await page.close();
    await service.close();
  }
});

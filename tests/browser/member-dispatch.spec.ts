import { expect, test } from '@playwright/test';
import { startService } from '../fixtures/service.js';

test('负责人点名后，只有选中的工作人员收到指令；同岗其他人仍可收到全岗指令', async ({ browser, page }) => {
  const service = await startService();
  const recipient = await browser.newPage();
  const colleague = await browser.newPage();
  try {
    const activity = await service.activity('虚构定向调度', '演练');
    const station = await service.station(activity.id, '入口签到');
    const { invitations: [second] } = await service.json<{ invitations: { url: string }[] }>(
      '/api/activities/' + activity.id + '/stations/' + station.id + '/invitations',
      { count: 1 }, service.owner,
    );
    for (const [phone, url, name] of [
      [recipient, station.url, '虚构小林'], [colleague, second.url, '虚构小周'],
    ] as const) {
      await phone.goto(url);
      await expect(phone.getByRole('link', { name: /^以「/ })).toHaveCount(0);
      await phone.getByLabel('姓名或称呼').fill(name);
      await phone.getByRole('button', { name: '加入岗位' }).click();
      await expect(phone.locator('.personal-attendance')).toContainText(name);
    }
    await page.goto(service.origin + '/?activity=' + activity.id);
    await page.getByLabel('用户名').fill(service.username);
    await page.getByLabel('密码').fill(service.password);
    await page.getByRole('button', { name: '登录工作台' }).click();
    await page.getByRole('button', { name: '指定人员', exact: true }).click();
    const publish = page.getByRole('button', { name: '发布指令' });
    await expect(publish).toBeDisabled();
    await page.getByRole('checkbox', { name: '虚构小林 · 入口签到' }).check();
    const personal = '请核对虚构备用签到表';
    await page.getByLabel('指令内容').fill(personal);
    await publish.click();
    const mine = recipient.locator('.task').filter({ hasText: personal });
    await mine.getByRole('button', { name: '确认收到' }).click();
    await mine.getByRole('button', { name: '报告完成' }).click();
    await page.getByRole('button', { name: '查看入口签到详情' }).click();
    const report = page.locator('.task').filter({ hasText: personal });
    await expect(report).toContainText('已完成');
    await expect(report.getByLabel('已回执人员')).toContainText('虚构小林');
    await expect(report).not.toContainText('虚构小周');
    await page.getByRole('button', { name: '单岗位', exact: true }).click();
    await page.getByLabel('指令内容').fill('虚构全岗集合');
    await publish.click();
    await colleague.reload();
    await expect(colleague.getByRole('heading', { name: '虚构全岗集合' })).toBeVisible();
    await expect(colleague.locator('.task').filter({ hasText: personal })).toHaveCount(0);
  } finally {
    await Promise.all([recipient.close(), colleague.close(), page.close()]);
    await service.close();
  }
});

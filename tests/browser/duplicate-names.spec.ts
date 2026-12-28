import { expect, test } from '@playwright/test';
import { startService } from '../fixtures/service.js';

test('同岗重名时，负责人按本人看到的编号点名、核对回执并单独呼叫', async ({
  browser,
  page: manager,
}) => {
  const service = await startService();
  const first = await browser.newPage();
  const second = await browser.newPage();
  try {
    const activity = await service.activity('虚构同名人员演练', '课程测试');
    const station = await service.station(activity.id, '主持岗');
    const { invitations } = await service.json<{ invitations: { memberId: string; url: string }[] }>(
      '/api/activities/' + activity.id + '/stations/' + station.id + '/invitations',
      { count: 1 },
      service.owner,
    );
    for (const [worker, url] of [
      [first, station.url],
      [second, invitations[0].url],
    ] as const) {
      await worker.goto(url);
      await worker.getByLabel('姓名或称呼').fill(service.username);
      await worker.getByRole('button', { name: '加入岗位' }).click();
      await expect(worker.locator('.personal-attendance')).toContainText(service.username);
    }
    const labels = await Promise.all(
      [first, second].map(async (worker) => {
        const identity = worker.locator('.personal-attendance .muted');
        await expect(identity).toContainText(service.username + ' #');
        await expect(identity).toContainText(/ #[0-9a-f]{6}(?:-\d+)? · /i);
        return (await identity.innerText()).split(' · ')[0];
      }),
    );
    expect(labels[0]).not.toEqual(labels[1]);

    await manager.goto(service.origin + '/?activity=' + activity.id);
    await manager.getByLabel('用户名').fill(service.username);
    await manager.getByLabel('密码').fill(service.password);
    await manager.getByRole('button', { name: '登录工作台' }).click();
    await manager.getByRole('button', { name: '查看主持岗详情' }).click();
    await manager.locator('summary').filter({ hasText: '到岗名单' }).click();
    await manager.getByRole('button', { name: '指定人员', exact: true }).click();
    const roster = manager.getByRole('list', { name: '到岗名单' });
    const recipient = (name: string) =>
      manager.getByRole('checkbox', { name: name + ' · 主持岗', exact: true });
    for (const label of labels) {
      await expect(roster.getByText(label, { exact: true })).toBeVisible();
      await expect(recipient(label)).toBeVisible();
    }
    await expect(recipient(labels[1])).toHaveValue(invitations[0].memberId);
    await recipient(labels[1]).check();
    const personal = '请核对虚构开场稿';
    await manager.getByLabel('指令内容').fill(personal);
    await manager.getByRole('button', { name: '发布指令' }).click();
    const task = second.locator('.task').filter({ hasText: personal });
    await task.getByRole('button', { name: '确认收到' }).click();
    const report = manager.locator('.task').filter({ hasText: personal });
    await expect(report.getByLabel('已回执人员')).toContainText(labels[1] + ' · ');
    await expect(report.locator('.member-receipts li')).toHaveCount(1);

    // 等第一人收到后发的全岗任务，确认其页面已同步，再检查定向任务没有泄露。
    await manager.getByRole('button', { name: '单岗位', exact: true }).click();
    await manager.getByLabel('指令内容').fill('虚构全岗联排');
    await manager.getByRole('button', { name: '发布指令' }).click();
    for (const worker of [first, second]) {
      await expect(worker.getByRole('heading', { name: '虚构全岗联排' })).toBeVisible();
    }
    await expect(first.locator('.task').filter({ hasText: personal })).toHaveCount(0);

    for (const page of [manager, first, second]) {
      await page.getByRole('button', { name: '岗位对讲' }).click();
      await page.getByRole('button', { name: '加入收听' }).click();
    }
    await first.getByText('单独呼叫', { exact: true }).click();
    const colleagues = first.getByLabel('同频道联系人');
    for (const name of [labels[1], service.username + '（负责人）']) {
      await expect(colleagues.getByRole('option', { name, exact: true })).toHaveCount(1);
    }

    await manager.getByText('单独呼叫', { exact: true }).click();
    const contacts = manager.getByLabel('同频道联系人');
    for (const label of labels) {
      await expect(contacts.getByRole('option', { name: label, exact: true })).toHaveCount(1);
    }
    await contacts.selectOption({ label: labels[1] });
    await manager.getByRole('button', { name: '发起呼叫' }).click();
    await expect(second.getByText(service.username + '（负责人） 邀请你单独对讲')).toBeVisible();
    await second.getByRole('button', { name: '接听', exact: true }).click();
    await expect(manager.getByText('只有你们两人能收听')).toBeVisible();
    await expect(manager.getByText('单独对讲 · ' + labels[1], { exact: true })).toBeVisible();
    await expect(first.getByText(/频道内\s*1\s*人/)).toBeVisible();
  } finally {
    await Promise.all([first.close(), second.close(), manager.close()]);
    await service.close();
  }
});

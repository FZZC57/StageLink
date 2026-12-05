import { expect, test } from '@playwright/test';
import { startService } from '../fixtures/service.js';

test('换人保持一个名额，新人重新到岗，历史指令显示原成员的回执', async ({ browser, page: manager }) => {
  const service = await startService();
  const firstPhone = await browser.newContext();
  const nextPhone = await browser.newContext();
  try {
    const activity = await service.activity('虚构轮班演练', '课程测试');
    const station = await service.station(activity.id, '虚构签到岗');
    const first = await firstPhone.newPage();
    const next = await nextPhone.newPage();
    await first.goto(station.url);
    await first.getByLabel('姓名或称呼').fill('虚构小林');
    await first.getByRole('button', { name: '加入岗位' }).click();
    await first.getByRole('button', { name: '确认本人到岗' }).click();

    await manager.goto(service.origin + '/?activity=' + activity.id);
    await manager.getByLabel('用户名').fill(service.username);
    await manager.getByLabel('密码').fill(service.password);
    await manager.getByRole('button', { name: '登录工作台' }).click();
    await expect(manager.locator('.station-row')).toContainText('到岗 1 / 1 人');
    await manager.getByLabel('指令内容').fill('虚构换班前指令');
    await manager.getByRole('button', { name: '发布指令' }).click();
    await first.getByRole('button', { name: '确认收到' }).click();
    await expect(first.locator('.personal-receipt')).toContainText('本人已回执');
    await manager.getByLabel('指令内容').fill('虚构交班时尚未确认的指令');
    await manager.getByRole('button', { name: '发布指令' }).click();
    await expect(first.getByText('虚构交班时尚未确认的指令')).toBeVisible();

    await manager.getByRole('button', { name: '岗位与邀请' }).click();
    const roster = manager.locator('.invite-row');
    const original = roster.locator('li[data-member-id]').filter({ hasText: '虚构小林' });
    await original.getByRole('button', { name: '补发加入链接' }).click();
    const recoveryLink = await original.getByLabel('本机加入链接').inputValue();
    await next.goto(recoveryLink);
    await next.getByLabel('姓名或称呼').fill('虚构小周');
    await next.getByRole('button', { name: '加入岗位' }).click();
    await expect(next.getByRole('alert')).toContainText('首次加入时的称呼');
    await expect(next.getByLabel('姓名或称呼')).toBeVisible();
    await expect(first.locator('.connection')).toContainText('已连接');

    await original.getByRole('button', { name: '更换成员', exact: true }).click();
    await original.getByRole('button', { name: '取消更换' }).click();
    await expect(roster).toContainText('到岗 1 / 1 人');
    await original.getByRole('button', { name: '更换成员', exact: true }).click();
    await original.getByRole('button', { name: '确认更换成员', exact: true }).click();
    await expect(original).toHaveCount(0);
    await expect(roster).toContainText('到岗 0 / 1 人');
    await expect(first.getByRole('heading', { name: '加入执行岗位' })).toBeVisible();
    const newLink = await roster.getByLabel('本机加入链接').inputValue();
    expect(newLink).not.toBe(recoveryLink);
    await next.goto(newLink);
    await next.getByLabel('姓名或称呼').fill('虚构小周');
    await next.getByRole('button', { name: '加入岗位' }).click();
    await expect(next.getByRole('button', { name: '确认本人到岗' })).toBeEnabled();
    await expect(roster).toContainText('到岗 0 / 1 人');
    await next.getByRole('button', { name: '确认本人到岗' }).click();
    await expect(roster).toContainText('到岗 1 / 1 人');

    await manager.getByRole('button', { name: '现场总览' }).click();
    await manager.getByRole('button', { name: '查看虚构签到岗详情' }).click();
    const past = manager.locator('.task').filter({ hasText: '虚构换班前指令' });
    await expect(past.getByLabel('已回执人员')).toContainText('虚构小林');
    await expect(past.getByLabel('已回执人员')).toContainText('已换下');
    await expect(past).not.toContainText('虚构小周');
    const missed = manager.locator('.task').filter({ hasText: '虚构交班时尚未确认的指令' });
    await expect(missed.getByLabel('换下前未回执人员')).toContainText('虚构小林');
    await expect(missed.getByLabel('未回执人员', { exact: true })).toHaveCount(0);
    await manager.getByLabel('指令内容').fill('虚构换班后指令');
    await manager.getByRole('button', { name: '发布指令' }).click();
    const current = manager.locator('.task').filter({ hasText: '虚构换班后指令' });
    await expect(current.getByLabel('未回执人员')).toContainText('虚构小周');
    await expect(current).not.toContainText('虚构小林');
  } finally {
    await Promise.all([firstPhone.close(), nextPhone.close(), manager.close()]);
    await service.close();
  }
});

test('关页后从固定入口或已用邀请返回本人的岗位', async ({ browser, context, page }) => {
  const service = await startService();
  const otherBrowser = await browser.newContext();
  try {
    const activity = await service.activity('虚构校园开放日', '课程测试');
    const station = await service.station(activity.id, '签到岗');
    await page.goto(station.url);
    await page.getByLabel('姓名或称呼').fill('虚构签到员');
    await page.route(
      '**/api/join?*',
      (route) =>
        route.fulfill({
          status: 503,
          json: { message: '服务暂时不可用' },
        }),
      { times: 1 },
    );
    await page.getByRole('button', { name: '加入岗位' }).click();
    await expect(page.getByRole('alert')).toContainText('服务暂时不可用');
    await page.getByRole('button', { name: '加入岗位' }).click();
    await expect(page.locator('.personal-attendance')).toContainText('虚构签到员');
    const entry = await page.getByRole('link', { name: '岗位固定入口（可收藏）' }).getAttribute('href');
    expect(entry).toBe('/station');
    await page.close();

    const reopened = await context.newPage();
    await reopened.goto(service.origin + entry);
    await expect(reopened.locator('.personal-attendance')).toContainText('虚构签到员');
    let joinRequests = 0;
    reopened.on('request', (request) => {
      if (new URL(request.url()).pathname === '/api/join') joinRequests++;
    });
    await reopened.goto(station.url);
    await reopened.getByRole('link', { name: '以「虚构签到员」返回签到岗' }).click();
    await expect(reopened.locator('.personal-attendance')).toContainText('虚构签到员');
    expect(joinRequests).toBe(0);

    const outsider = await otherBrowser.newPage();
    await outsider.goto(station.url);
    await expect(outsider.getByRole('alert')).toContainText('链接已失效或已使用');
    await expect(outsider.getByText('虚构签到员', { exact: false })).toHaveCount(0);
    await expect(outsider.getByRole('button', { name: '加入岗位' })).toHaveCount(0);
    await expect(outsider.getByText(/补发本人原名额/)).toBeVisible();
    await outsider.goto(service.origin + '/join');
    await expect(outsider.getByRole('alert')).toContainText('链接缺少邀请凭据');
    await expect(outsider.getByRole('button', { name: '加入岗位' })).toHaveCount(0);
    await outsider.goto(service.origin + '/station');
    await expect(outsider.getByRole('heading', { name: '加入执行岗位' })).toBeVisible();
    await expect(outsider.locator('.personal-attendance')).toHaveCount(0);
    await reopened.close();
  } finally {
    await otherBrowser.close();
    await service.close();
  }
});

test('同一浏览器连续打开同岗邀请，只有确认加入后才切换成员', async ({ page, context }) => {
  const service = await startService();
  try {
    const activity = await service.activity('虚构志愿者培训', '课程测试');
    const first = await service.station(activity.id, '签到岗');
    const { invitations: [next] } = await service.json<{ invitations: { url: string }[] }>(
      '/api/activities/' + activity.id + '/stations/' + first.id + '/invitations',
      { count: 1 }, service.owner,
    );
    await page.goto(first.url);
    await page.getByLabel('姓名或称呼').fill('虚构小林');
    await page.getByRole('button', { name: '加入岗位' }).click();
    await expect(page.locator('.personal-attendance')).toContainText('虚构小林');

    const tab = await context.newPage();
    await tab.goto(next.url);
    await expect(tab.getByLabel('姓名或称呼')).toBeVisible();
    await expect(tab.getByRole('button', { name: '确认切换并加入' })).toBeVisible();
    await expect(tab.getByRole('link', { name: '以「虚构小林」返回签到岗' })).toHaveCount(0);
    await expect(page.locator('.personal-attendance')).toContainText('虚构小林');
    await tab.getByLabel('姓名或称呼').fill('虚构小周');
    await tab.getByRole('button', { name: '确认切换并加入' }).click();
    await expect(tab).toHaveURL(service.origin + '/station');
    await expect(tab.locator('.personal-attendance')).toContainText('虚构小周');
    await expect(page.locator('.personal-attendance')).toContainText('虚构小周');
    await tab.goto(first.url);
    await expect(tab.getByRole('alert')).toContainText('链接已失效或已使用');
    await expect(tab.getByRole('link', { name: '以「虚构小周」返回签到岗' })).toHaveCount(0);
    await expect(tab.getByText('虚构小林', { exact: false })).toHaveCount(0);
    await tab.close();
    await page.close();
  } finally {
    await service.close();
  }
});

test('邀请页恢复网络后可重试，身份变化需重新确认且不消耗邀请', async ({ page }) => {
  const service = await startService();
  try {
    const activity = await service.activity('虚构演练', '课程测试');
    const first = await service.station(activity.id, '虚构引导岗');
    const second = await service.station(activity.id, '虚构赛道引导');
    await page.route('**/api/join/preview?*', (route) => route.abort(), { times: 1 });
    await page.goto(second.url);
    await page.getByRole('button', { name: '重新核对邀请' }).click();
    await expect(page.getByRole('button', { name: '加入岗位', exact: true })).toBeVisible();
    const accepted = await page.request.post(service.origin + '/api/join?role=station', {
      headers: { origin: service.origin }, data: { token: first.token, name: '虚构小林' },
    });
    expect(accepted.status()).toBe(200);
    await page.getByLabel('姓名或称呼').fill('虚构小周');
    await page.getByRole('button', { name: '加入岗位', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('身份已变化');
    await expect(page.getByText(/此浏览器已登录「虚构小林」/)).toBeVisible();
    await expect(page.getByRole('link', { name: '以「虚构小林」返回虚构引导岗' })).toHaveCount(0);
    await page.getByLabel('姓名或称呼').fill('虚构小周');
    await page.getByRole('button', { name: '确认切换并加入' }).click();
    await expect(page.locator('.personal-attendance')).toContainText('虚构小周');
  } finally {
    await page.close();
    await service.close();
  }
});

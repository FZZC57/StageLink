import { expect, test } from '@playwright/test';
import { startService } from '../fixtures/service.js';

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
    await reopened.getByRole('link', { name: '返回我的岗位' }).click();
    await expect(reopened.locator('.personal-attendance')).toContainText('虚构签到员');
    expect(joinRequests).toBe(0);

    const outsider = await otherBrowser.newPage();
    await outsider.goto(station.url);
    await outsider.getByLabel('姓名或称呼').fill('虚构其他成员');
    await outsider.getByRole('button', { name: '加入岗位' }).click();
    await expect(outsider.getByRole('alert')).toContainText('链接已失效或已使用');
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

test('已有身份时，确认切换后才兑换新邀请', async ({ page }) => {
  const service = await startService();
  try {
    const activity = await service.activity('虚构志愿者培训', '课程测试');
    const first = await service.station(activity.id, '签到岗');
    const next = await service.station(activity.id, '引导岗');
    await page.goto(first.url);
    await page.getByLabel('姓名或称呼').fill('虚构小林');
    await page.getByRole('button', { name: '加入岗位' }).click();
    await expect(page.locator('.personal-attendance')).toContainText('虚构小林');

    await page.goto(first.url);
    await page.getByRole('button', { name: '改用这份邀请' }).click();
    await page.getByLabel('姓名或称呼').fill('虚构小林');
    await page.getByRole('button', { name: '确认切换并加入' }).click();
    await expect(page.getByRole('alert')).toContainText('链接已失效或已使用');
    await expect(page.getByRole('button', { name: '确认切换并加入' })).toHaveCount(0);
    await page.getByRole('link', { name: '返回我的岗位' }).click();
    await expect(page.locator('.personal-attendance')).toContainText('虚构小林');

    await page.goto(next.url);
    await expect(page.getByLabel('姓名或称呼')).toHaveCount(0);
    await page.getByRole('button', { name: '改用这份邀请' }).click();
    await page.getByRole('link', { name: '返回我的岗位' }).click();
    await expect(page.locator('.personal-attendance')).toContainText('虚构小林');

    await page.goto(next.url);
    await page.getByRole('button', { name: '改用这份邀请' }).click();
    await page.getByLabel('姓名或称呼').fill('虚构小周');
    await page.getByRole('button', { name: '确认切换并加入' }).click();
    await expect(page).toHaveURL(service.origin + '/station');
    await expect(page.locator('.personal-attendance')).toContainText('虚构小周');
    await page.close();
  } finally {
    await service.close();
  }
});

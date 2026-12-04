import { expect, test } from '@playwright/test';
import { startService } from '../fixtures/service.js';

test('岗位恢复网络后补齐离线指令，人工确认才产生回执', async ({ browser, page: manager }) => {
  const service = await startService();
  const phone = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  const worker = await phone.newPage();
  const text = '请检查虚构入口标牌';
  let holdSnapshot = false;
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    await worker.routeWebSocket('**/ws?*', (client) => {
      const server = client.connectToServer();
      server.onMessage(async (data) => {
        if (holdSnapshot) await gate;
        client.send(data);
      });
    });
    const activity = await service.activity('虚构断线演练', '课程测试');
    const station = await service.station(activity.id, '签到岗');
    await manager.goto(service.origin);
    await manager.getByLabel('用户名').fill(service.username);
    await manager.getByLabel('密码').fill(service.password);
    await manager.getByRole('button', { name: '登录工作台' }).click();
    await manager.getByRole('button', { name: '虚构断线演练' }).click();
    await worker.goto(station.url);
    await worker.getByLabel('姓名或称呼').fill('虚构签到员');
    await worker.getByRole('button', { name: '加入岗位' }).click();
    await manager.getByRole('button', { name: '查看签到岗详情' }).click();
    const ready = worker.getByRole('button', { name: '已准备，确认到岗' });
    await expect(ready).toBeEnabled();
    const earlierText = '请检查虚构签到表';
    await manager.getByLabel('指令内容').fill(earlierText);
    await manager.getByRole('button', { name: '发布指令' }).click();
    const earlierAck = worker
      .locator('.task')
      .filter({ hasText: earlierText })
      .getByRole('button', { name: '确认收到' });
    await expect(earlierAck).toBeEnabled();
    await phone.setOffline(true);
    await expect(worker.getByRole('status')).toContainText('连接中断');
    await expect(ready).toBeDisabled();
    await expect(earlierAck).toBeDisabled();
    await manager.getByLabel('指令内容').fill(text);
    await manager.getByRole('button', { name: '发布指令' }).click();
    const managerTask = manager.locator('.task').filter({ hasText: text });
    const workerTask = worker.locator('.task').filter({ hasText: text });
    await expect(managerTask).toContainText('待确认');
    await expect(workerTask).toHaveCount(0);
    holdSnapshot = true;
    await phone.setOffline(false);
    await expect(worker.getByRole('status')).toContainText('正在同步');
    await expect(ready).toBeDisabled();
    await expect(earlierAck).toBeDisabled();
    release();
    await expect(workerTask).toHaveCount(1);
    await expect(workerTask).toContainText('待确认');
    await expect(earlierAck).toBeEnabled();
    await expect(ready).toBeEnabled();
    await expect(managerTask).toContainText('待确认');
    await workerTask.getByRole('button', { name: '确认收到' }).click();
    await expect(managerTask).toContainText('已确认');
    await expect(workerTask).toContainText('已确认');
    await manager.getByRole('button', { name: '执行记录' }).click();
    await manager.getByLabel('本页关键词').fill(text);
    const entries = manager.getByRole('listitem').filter({ hasText: text });
    await expect(entries).toHaveCount(2);
    await expect(entries.filter({ hasText: '确认收到' })).toHaveCount(1);
    await expect(entries.filter({ hasText: '签到岗 · ' + text })).toHaveCount(1);
  } finally {
    release();
    await phone.close();
    await service.close();
  }
});

test('浏览器误报离线时，岗位首次进入和手动重连都能同步本机服务', async ({ page }) => {
  const service = await startService();
  try {
    const activity = await service.activity('虚构局域网演练', '课程测试');
    const station = await service.station(activity.id, '虚构引导岗');
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'onLine', { get: () => false });
    });
    const joined = await page.request.post(service.origin + '/api/join?role=station', {
      headers: { origin: service.origin },
      data: { token: station.token, name: '虚构引导员' },
    });
    expect(joined.status()).toBe(200);
    await page.goto(service.origin + '/station');
    const ready = page.getByRole('button', { name: '已准备，确认到岗' });
    await expect(page.getByRole('heading', { name: '虚构引导岗' })).toBeVisible();
    await expect(ready).toBeEnabled();

    await page.evaluate(() => window.dispatchEvent(new Event('offline')));
    await expect(ready).toBeDisabled();
    await page.getByRole('button', { name: '立即重连' }).click();
    await expect(page.locator('.connection')).toHaveText('已连接');
    await expect(ready).toBeEnabled();
  } finally {
    await page.close();
    await service.close();
  }
});

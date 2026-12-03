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
  let disconnected = false;
  let holdSnapshot = false;
  let disconnect = () => {};
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    await worker.routeWebSocket('**/ws?*', (client) => {
      if (disconnected) {
        client.close({ code: 4001 });
        return;
      }
      const server = client.connectToServer();
      disconnect = () => {
        client.close({ code: 4001 });
        server.close();
      };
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
    const attendance = worker.getByRole('button', { name: '确认到岗' });
    const ready = worker.getByRole('button', { name: '提交准备状态' });
    await expect(ready).toBeEnabled();
    await expect(attendance).toBeEnabled();
    const earlierText = '请检查虚构签到表';
    await manager.getByLabel('指令内容').fill(earlierText);
    await manager.getByRole('button', { name: '发布指令' }).click();
    const earlierAck = worker
      .locator('.task')
      .filter({ hasText: earlierText })
      .getByRole('button', { name: '确认收到' });
    await expect(earlierAck).toBeEnabled();
    disconnected = true;
    await phone.setOffline(true);
    disconnect();
    await expect(worker.getByRole('status')).toContainText('连接中断');
    await expect(ready).toBeDisabled();
    await expect(attendance).toBeDisabled();
    await expect(earlierAck).toBeDisabled();
    await manager.getByLabel('指令内容').fill(text);
    await manager.getByRole('button', { name: '发布指令' }).click();
    const managerTask = manager.locator('.task').filter({ hasText: text });
    const workerTask = worker.locator('.task').filter({ hasText: text });
    await expect(managerTask).toContainText('待确认');
    await expect(workerTask).toHaveCount(0);
    disconnected = false;
    holdSnapshot = true;
    await phone.setOffline(false);
    await expect(worker.getByRole('status')).toContainText('正在同步');
    await expect(ready).toBeDisabled();
    await expect(attendance).toBeDisabled();
    await expect(earlierAck).toBeDisabled();
    release();
    await expect(workerTask).toHaveCount(1);
    await expect(workerTask).toContainText('待确认');
    await expect(earlierAck).toBeEnabled();
    await expect(ready).toBeEnabled();
    await expect(attendance).toBeEnabled();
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

import { expect, test } from '@playwright/test';
import { startService } from '../fixtures/service.js';

test('虚构任务只丢发令回复，原连接保持在线，浏览器超时后查原请求而不再发令', async ({ page }) => {
  const service = await startService();
  try {
    const activity = await service.activity('虚构回执核实', '测试');
    await service.station(activity.id, '虚构主持岗');
    const sent: string[] = [];
    const dropped: string[] = [];
    let connections = 0;
    await page.routeWebSocket('**/ws?*', (client) => {
      connections++;
      const upstream = client.connectToServer();
      client.onMessage((data) => {
        const frame = JSON.parse(String(data));
        if (frame.type === 'publish') sent.push(frame.requestId);
        upstream.send(data);
      });
      upstream.onMessage((data) => {
        const frame = JSON.parse(String(data));
        if (frame.type === 'result') dropped.push(frame.requestId);
        else client.send(data);
      });
    });
    await page.goto(service.origin + '/?activity=' + activity.id);
    await page.getByLabel('用户名').fill(service.username);
    await page.getByLabel('密码').fill(service.password);
    await page.getByRole('button', { name: '登录工作台' }).click();
    await page.getByLabel('指令内容').fill('虚构试音任务');
    const prior = connections;
    const lookup = page.waitForResponse('**/requests/*', { timeout: 16000 });
    await page.getByRole('button', { name: '发布指令' }).click();
    const response = await lookup;
    expect(response.status()).toBe(200);
    expect(sent).toHaveLength(1);
    expect(dropped).toEqual(sent);
    expect(new URL(response.url()).pathname.split('/').at(-1)).toBe(sent[0]);
    await expect(page.getByText('操作已保存', { exact: true })).toBeVisible();
    expect(connections).toBe(prior);
    const view = await service.json<{ tasks: { id: string }[] }>(
      '/api/activities/' + activity.id + '/snapshot', undefined, service.owner,
    );
    expect(view.tasks).toHaveLength(1);
    expect(view.tasks[0].id).toEqual((await response.json()).commandId);
  } finally {
    await page.close();
    await service.close();
  }
});

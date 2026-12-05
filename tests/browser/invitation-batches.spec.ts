import { expect, test } from '@playwright/test';
import { startService } from '../fixtures/service.js';

test('虚构岗位返回旧页面的迟到响应时，保留下一批邀请的恢复凭据', async ({ page }) => {
  const service = await startService();
  try {
    const activity = await service.activity('虚构社团演练', '演练');
    await service.json('/api/activities/' + activity.id + '/stations', { name: '虚构引导岗' }, service.owner);
    await page.goto(service.origin + '/?activity=' + activity.id + '&view=stations');
    await page.getByLabel('用户名').fill(service.username);
    await page.getByLabel('密码').fill(service.password);
    await page.getByRole('button', { name: '登录工作台' }).click();
    const ids: string[] = [];
    let deliverFirst: (() => Promise<void>) | undefined;
    await page.route((url) => url.pathname.endsWith('/invitations'), async (route) => {
      const number = ids.push(route.request().postDataJSON().requestId);
      const response = await route.fetch();
      if (number === 1) deliverFirst = () => route.fulfill({ response });
      else if (number === 3) await route.abort('connectionreset');
      else await route.fulfill({ response });
    });
    const generate = page.getByRole('button', { name: '生成人员邀请' });
    const retry = page.getByRole('button', { name: '重试原批次' });
    await generate.click();
    await expect.poll(() => Boolean(deliverFirst)).toBe(true);
    await page.getByRole('button', { name: '现场总览' }).click();
    await page.getByRole('button', { name: '岗位与邀请' }).click();
    await retry.click();
    await expect(page.getByText('已核实原批次，共生成 1 份邀请，目前仍有效 1 份。')).toBeVisible();
    await generate.click();
    await expect(page.getByText('尚未收到邀请结果，请重试原批次。')).toBeVisible();
    const late = page.waitForResponse((response) => response.request().postDataJSON()?.requestId === ids[0]);
    await deliverFirst!();
    await (await late).finished();
    await page.getByRole('button', { name: '现场总览' }).click();
    await page.getByRole('button', { name: '岗位与邀请' }).click();
    await expect(retry).toBeVisible();
    await page.reload();
    await retry.click();
    await expect(page.getByText('已核实原批次，共生成 1 份邀请，目前仍有效 1 份。')).toBeVisible();
    await expect(page.getByText('到岗 0 / 2 人')).toBeVisible();
    expect(ids).toEqual([ids[0], ids[0], ids[2], ids[2]]);
    expect(ids[2]).not.toBe(ids[0]);
  } finally {
    await service.close();
  }
});

test('虚构岗位生成两份邀请丢回包，刷新后重试原批次，再主动增员', async ({ page }) => {
  const service = await startService();
  try {
    const activity = await service.activity('虚构校赛邀请', '演练');
    await service.json('/api/activities/' + activity.id + '/stations', { name: '虚构签到岗' }, service.owner);
    await page.goto(service.origin + '/?activity=' + activity.id + '&view=stations');
    await page.getByLabel('用户名').fill(service.username);
    await page.getByLabel('密码').fill(service.password);
    await page.getByRole('button', { name: '登录工作台' }).click();
    const ids: string[] = [];
    await page.route((url) => url.pathname.endsWith('/invitations'), async (route) => {
      ids.push(route.request().postDataJSON().requestId);
      const response = await route.fetch();
      if (ids.length === 1) await route.abort('connectionreset');
      else await route.fulfill({ response });
    });
    const count = page.getByLabel('本次邀请人数');
    await count.fill('2');
    await page.getByRole('button', { name: '生成人员邀请' }).click();
    await expect(page.getByText('尚未收到邀请结果，请重试原批次。')).toBeVisible();
    await page.reload();
    await expect(count).toHaveValue('2');
    await expect(count).toBeDisabled();
    await page.getByRole('button', { name: '重试原批次' }).click();
    await expect(page.getByText('已核实原批次，共生成 2 份邀请，目前仍有效 2 份。')).toBeVisible();
    await expect(page.getByText('到岗 0 / 2 人')).toBeVisible();
    await page.getByRole('button', { name: '生成人员邀请' }).click();
    await expect(page.getByText('到岗 0 / 4 人')).toBeVisible();
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[0]);
  } finally {
    await service.close();
  }
});

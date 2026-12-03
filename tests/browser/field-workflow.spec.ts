import { expect, test } from '@playwright/test';
import { startService } from '../fixtures/service.js';

test('新负责人自行注册、建立活动，退出后能从原活动地址登录返回', async ({ page }) => {
  const service = await startService();
  const username = '虚构讲座负责人';
  try {
    const other = await service.activity('虚构的其他负责人活动', '讲座');
    await page.goto(service.origin);
    await page.getByRole('link', { name: '注册负责人账号' }).click();
    await expect(page).toHaveURL(service.origin + '/register');
    await page.reload();
    await page.getByLabel('用户名', { exact: true }).fill(service.username);
    await page.getByLabel('密码', { exact: true }).fill(service.password);
    await page.getByRole('button', { name: '注册并进入工作台' }).click();
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(page.getByLabel('用户名', { exact: true })).toHaveValue(service.username);
    await page.getByLabel('用户名', { exact: true }).fill(username);
    await page.getByRole('button', { name: '注册并进入工作台' }).click();
    await expect(page.getByRole('heading', { name: '活动工作台' })).toBeVisible();
    await expect(page.locator('header').getByText(username, { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '虚构的其他负责人活动' })).toHaveCount(0);
    await page.goto(service.origin + '/?activity=' + other.id);
    await expect(page.getByRole('alert')).toContainText('当前账号无法打开此活动');
    await page.getByRole('button', { name: /全部活动/ }).click();
    await page.getByRole('button', { name: /新建活动/ }).click();
    await page.getByLabel('活动名称').fill('虚构的首场讲座');
    await page.getByRole('button', { name: '创建并进入' }).click();
    await expect(page.getByRole('heading', { name: '虚构的首场讲座' })).toBeVisible();
    const room = page.url();
    await page.getByRole('button', { name: '退出', exact: true }).click();
    await expect(page.getByRole('button', { name: '登录工作台' })).toBeVisible();
    await page.goto(room);
    await page.getByLabel('用户名', { exact: true }).fill(username);
    await page.getByLabel('密码', { exact: true }).fill(service.password);
    await page.getByRole('button', { name: '登录工作台' }).click();
    await expect(page).toHaveURL(room);
    await expect(page.getByRole('heading', { name: '虚构的首场讲座' })).toBeVisible();
    await expect(page.getByRole('button', { name: '岗位与邀请' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  } finally {
    await page.close();
    await service.close();
  }
});

test('负责人创建活动和岗位，手机端准备、确认、刷新后报告完成', async ({ browser }) => {
  const service = await startService();
  const desktop = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const phone = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  const manager = await desktop.newPage();
  const worker = await phone.newPage();
  const taskText = '请清点入口处的签到表';
  const pageErrors: string[] = [];
  for (const page of [manager, worker]) page.on('pageerror', (error) => pageErrors.push(error.message));
  try {
    await manager.goto(service.origin);
    await manager.getByLabel('用户名').fill(service.username);
    await manager.getByLabel('密码').fill(service.password);
    await manager.getByRole('button', { name: '登录工作台' }).click();
    await manager.getByRole('button', { name: /新建活动/ }).click();
    await manager.getByLabel('活动名称').fill('学术交流会');
    await manager.getByLabel('活动类型').fill('讲座');
    await manager.getByRole('button', { name: '创建并进入' }).click();
    await expect(manager.getByRole('button', { name: '岗位与邀请' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await manager.reload();
    await expect(manager.getByRole('button', { name: '岗位与邀请' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await manager.getByLabel('岗位名称').fill('签到');
    await manager.getByRole('button', { name: '添加岗位' }).click();
    await manager.getByRole('button', { name: '生成加入链接' }).click();
    await expect(manager.getByAltText('签到加入二维码')).toBeVisible();
    const invite = await manager.getByLabel('加入链接', { exact: true }).inputValue();
    expect(new URL(invite).origin).toBe(service.origin);
    await worker.goto(invite);
    await worker.getByRole('button', { name: '加入岗位' }).click();
    await expect(worker.getByRole('heading', { name: '签到', exact: true })).toBeVisible();
    await worker.getByLabel('上报状态').selectOption('READY');
    await worker.getByRole('button', { name: '提交准备状态' }).click();
    await manager.getByRole('button', { name: '现场总览' }).click();
    await expect(manager.getByText('已准备', { exact: true })).toBeVisible();
    await manager.getByLabel('目标岗位').selectOption({ label: '签到' });
    await manager.getByLabel('指令内容').fill(taskText);
    await manager.getByRole('button', { name: '发布指令' }).click();
    const managerTask = manager
      .getByRole('article')
      .filter({ has: manager.getByRole('heading', { name: taskText }) });
    const workerTask = worker
      .getByRole('article')
      .filter({ has: worker.getByRole('heading', { name: taskText }) });
    await expect(managerTask).toContainText('待确认');
    await workerTask.getByRole('button', { name: '确认收到' }).click();
    await expect(managerTask).toContainText('已确认');
    await worker.reload();
    await expect(workerTask).toContainText('已确认');
    expect(await worker.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
      true,
    );
    await workerTask.getByRole('button', { name: '报告完成' }).click();
    await expect(managerTask).toContainText('已完成');
    await manager.getByRole('button', { name: '执行记录' }).click();
    await manager.getByLabel('本页关键词').fill(taskText);
    await expect(manager.getByRole('listitem').filter({ hasText: taskText })).toHaveCount(3);
    expect(pageErrors).toEqual([]);
  } finally {
    await Promise.all([desktop.close(), phone.close()]);
    await service.close();
  }
});

test('同一浏览器保留负责人和岗位会话，刷新及岗位退出互不影响', async ({ page: manager, context }) => {
  const service = await startService();
  try {
    const activity = await service.activity('虚构讲座', '讲座');
    await service.station(activity.id, '入口签到');
    await manager.goto(service.origin);
    await manager.getByLabel('用户名').fill(service.username);
    await manager.getByLabel('密码').fill(service.password);
    await manager.getByRole('button', { name: '登录工作台' }).click();
    await manager.getByRole('button', { name: '虚构讲座' }).click();

    await manager.getByRole('button', { name: '岗位与邀请' }).click();
    await manager.getByRole('button', { name: '生成加入链接' }).click();
    const [worker] = await Promise.all([
      context.waitForEvent('page'),
      manager.getByRole('link', { name: '在新标签页打开' }).click(),
    ]);
    await worker.getByRole('button', { name: '加入岗位' }).click();
    await expect(worker).toHaveURL(service.origin + '/station');
    await expect(worker.getByText('岗位人员', { exact: true })).toBeVisible();
    await expect(worker.getByRole('button', { name: '发布指令' })).toHaveCount(0);
    await expect(manager.getByText('活动负责人', { exact: true })).toBeVisible();

    const taskText = '请核对入口签到名单';
    await manager.getByRole('button', { name: '现场总览' }).click();
    await manager.getByLabel('目标岗位').selectOption({ label: '入口签到' });
    await manager.getByLabel('指令内容').fill(taskText);
    await manager.getByRole('button', { name: '发布指令' }).click();
    const managerTask = manager.getByRole('article').filter({ hasText: taskText });
    const workerTask = worker.getByRole('article').filter({ hasText: taskText });
    await workerTask.getByRole('button', { name: '确认收到' }).click();
    await expect(managerTask).toContainText('已确认');

    await Promise.all([manager.reload(), worker.reload()]);
    await expect(manager.getByText('活动负责人', { exact: true })).toBeVisible();
    await expect(worker.getByText('岗位人员', { exact: true })).toBeVisible();
    await expect(workerTask.getByRole('button', { name: '报告完成' })).toBeEnabled();
    await expect(managerTask).toContainText('已确认');

    await worker.getByRole('button', { name: '退出', exact: true }).click();
    await expect(worker.getByText('岗位人员', { exact: true })).toHaveCount(0);
    await expect(manager.getByText('活动负责人', { exact: true })).toBeVisible();
    await manager.getByRole('button', { name: '岗位与邀请' }).click();
    await manager.getByLabel('岗位名称').fill('会场协调');
    await manager.getByRole('button', { name: '添加岗位' }).click();
    await expect(manager.getByRole('heading', { name: '会场协调', exact: true })).toBeVisible();
  } finally {
    await context.close();
    await service.close();
  }
});

test('岗位关闭与重连后，总览自动刷新在线准备数并保留上报', async ({ page, browser }) => {
  const service = await startService();
  const stationContext = await browser.newContext();
  try {
    let managerOffline = false;
    let disconnectManager = async (): Promise<void> => {
      throw new Error('负责人页面未建立 WebSocket 连接');
    };
    await page.routeWebSocket('**/ws?*', (client) => {
      if (managerOffline) return client.close({ code: 1013 });
      client.connectToServer();
      disconnectManager = () => client.close({ code: 1013 });
    });
    const activity = await service.activity('虚构讲座', '讲座');
    const station = await service.station(activity.id, '入口签到');
    await page.goto(service.origin);
    await page.getByLabel('用户名').fill(service.username);
    await page.getByLabel('密码').fill(service.password);
    await page.getByRole('button', { name: '登录工作台' }).click();
    await page.getByRole('button', { name: '虚构讲座' }).click();
    const row = page.getByRole('article').filter({
      has: page.getByRole('heading', { name: '入口签到', exact: true }),
    });
    const onlineCount = page.getByText('在线岗位', { exact: true }).locator('..').locator('strong');
    const readyCount = page.getByText('在线且已准备', { exact: true }).locator('..').locator('strong');
    await expect(onlineCount).toHaveText('0 / 1');
    await expect(readyCount).toHaveText('0');

    const worker = await stationContext.newPage();
    await worker.goto(station.url);
    await worker.getByRole('button', { name: '加入岗位' }).click();
    await expect(onlineCount).toHaveText('1 / 1');
    await expect(readyCount).toHaveText('0');
    await worker.getByLabel('上报状态').selectOption('READY');
    await worker.getByRole('button', { name: '提交准备状态' }).click();
    await expect(readyCount).toHaveText('1');
    await expect(row.getByText('已准备', { exact: true })).toBeVisible();

    await worker.close();
    await expect(onlineCount).toHaveText('0 / 1');
    await expect(readyCount).toHaveText('0');
    await expect(row.getByText('终端离线', { exact: true })).toBeVisible();
    await expect(row.getByText('上次上报：已准备', { exact: true })).toBeVisible();

    const rejoined = await stationContext.newPage();
    await rejoined.goto(service.origin + '/station');
    await expect(onlineCount).toHaveText('1 / 1');
    await expect(readyCount).toHaveText('1');
    await expect(row.getByText('终端在线', { exact: true })).toBeVisible();
    await expect(row.getByText('已准备', { exact: true })).toBeVisible();

    managerOffline = true;
    await disconnectManager();
    await expect(onlineCount).toHaveText('— / 1');
    await expect(readyCount).toHaveText('—');
    await expect(row.getByText('连接状态待同步', { exact: true })).toBeVisible();

    managerOffline = false;
    await expect(onlineCount).toHaveText('1 / 1', { timeout: 20_000 });
    await expect(readyCount).toHaveText('1');
    await expect(row.getByText('终端在线', { exact: true })).toBeVisible();
  } finally {
    await Promise.all([page.close(), stationContext.close()]);
    await service.close();
  }
});

test('一次派给两个岗位，现场困难与完成回执各自更新', async ({ page: manager, browser }) => {
  const service = await startService();
  const first = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const second = await browser.newContext({ viewport: { width: 320, height: 720 } });
  try {
    const activity = await service.activity('虚构迎新演练', '迎新');
    const registration = await service.station(activity.id, '签到');
    const supplies = await service.station(activity.id, '物资');
    const registrationPage = await first.newPage();
    const suppliesPage = await second.newPage();
    for (const [worker, invitation] of [
      [registrationPage, registration],
      [suppliesPage, supplies],
    ] as const) {
      await worker.goto(invitation.url);
      await worker.getByRole('button', { name: '加入岗位' }).click();
    }
    await manager.goto(service.origin);
    await manager.getByLabel('用户名').fill(service.username);
    await manager.getByLabel('密码').fill(service.password);
    await manager.getByRole('button', { name: '登录工作台' }).click();
    await manager.getByRole('button', { name: '虚构迎新演练' }).click();
    await manager.getByRole('button', { name: '多岗位', exact: true }).click();
    await manager.getByRole('checkbox', { name: '签到', exact: true }).check();
    await manager.getByRole('checkbox', { name: '物资', exact: true }).check();
    const instruction = '请核对各自的迎新资料袋';
    await manager.getByLabel('指令内容').fill(instruction);
    await manager.getByRole('button', { name: '发布指令' }).click();
    const progress = manager
      .getByRole('article')
      .filter({ has: manager.getByRole('heading', { name: instruction }) });
    await expect(progress).toHaveCount(1);
    await registrationPage.getByRole('button', { name: '确认收到' }).click();
    await registrationPage.getByRole('button', { name: '报告完成' }).click();
    await expect(progress.getByRole('listitem').filter({ hasText: '签到' })).toContainText('已完成');
    await suppliesPage.getByRole('button', { name: '确认收到' }).click();
    await suppliesPage.getByRole('button', { name: '报告困难' }).click();
    await suppliesPage.getByLabel('困难说明').fill('还缺十个资料袋');
    await suppliesPage.getByRole('button', { name: '提交困难' }).click();
    await expect(progress.getByRole('listitem').filter({ hasText: '物资' })).toContainText(
      '还缺十个资料袋',
    );
    await expect(registrationPage.getByText('还缺十个资料袋')).toHaveCount(0);
    await suppliesPage.reload();
    await expect(suppliesPage.getByText('还缺十个资料袋')).toBeVisible();
    expect(await suppliesPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await suppliesPage.getByRole('button', { name: '恢复执行' }).click();
    await suppliesPage.getByRole('button', { name: '报告完成' }).click();
    await expect(progress).toContainText('完成 2 / 2');
    await manager.getByRole('button', { name: '执行记录' }).click();
    await expect(manager.getByRole('listitem').filter({ hasText: '还缺十个资料袋' })).toHaveCount(1);
  } finally {
    await Promise.all([first.close(), second.close(), manager.close()]);
    await service.close();
  }
});

for (const recovery of ['只读核实', '人工重试'] as const) {
  test('发令回复丢失，刷新后' + recovery, async ({ page }) => {
    const service = await startService();
    try {
      const activity = await service.activity('迎新活动', '迎新');
      await service.station(activity.id, '引导');
      const requestIds: string[] = [];
      let dropResult = true;
      let lookupAvailable = false;
      const lookupIds: string[] = [];
      await page.route('**/requests/*', async (route) => {
        if (!lookupAvailable) return route.abort();
        lookupIds.push(new URL(route.request().url()).pathname.split('/').at(-1)!);
        return route.continue();
      });
      await page.routeWebSocket('**/ws?*', (client) => {
        const upstream = client.connectToServer();
        client.onMessage((data) => {
          const frame = JSON.parse(String(data));
          if (frame.type === 'publish') requestIds.push(frame.requestId);
          upstream.send(data);
        });
        upstream.onMessage((data) => {
          const frame = JSON.parse(String(data));
          if (dropResult && frame.type === 'result') {
            dropResult = false;
            client.close({ code: 4001, reason: 'test disconnect' });
            upstream.close();
          } else client.send(data);
        });
      });
      await page.goto(service.origin);
      await page.getByLabel('用户名').fill(service.username);
      await page.getByLabel('密码').fill(service.password);
      await page.getByRole('button', { name: '登录工作台' }).click();
      await page.getByRole('button', { name: '迎新活动' }).click();
      await page.getByLabel('指令内容').fill('确认引导路线');
      await page.getByRole('button', { name: '发布指令' }).click();
      await expect(page.getByText(/结果待核实|结果查询暂时失败/)).toBeVisible();
      lookupAvailable = recovery === '只读核实';
      await page.reload();
      if (recovery === '人工重试') {
        const retry = page.getByRole('button', { name: '用原请求重试' });
        await expect(retry).toBeEnabled();
        expect(requestIds).toHaveLength(1);
        await expect(page.getByRole('button', { name: '发布指令' })).toBeDisabled();
        await retry.click();
      }
      await expect(page.getByText('操作已保存', { exact: true })).toBeVisible();
      if (recovery === '人工重试') expect(requestIds).toEqual([requestIds[0], requestIds[0]]);
      else {
        expect(requestIds).toHaveLength(1);
        expect(lookupIds).toContain(requestIds[0]);
      }
      await expect(page.getByRole('heading', { name: '确认引导路线' })).toHaveCount(1);
    } finally {
      await page.close();
      await service.close();
    }
  });
}

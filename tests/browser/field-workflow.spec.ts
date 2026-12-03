import { expect, test } from '@playwright/test';
import { startService } from '../fixtures/service.js';

test('负责人邀请人员，手机端到岗、确认任务、刷新后报告完成', async ({ browser }) => {
  const service = await startService();
  const desktop = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const phone = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  const manager = await desktop.newPage();
  const worker = await phone.newPage();
  const taskText = '请清点虚构入口处的签到表';
  const pageErrors: string[] = [];
  for (const page of [manager, worker]) page.on('pageerror', (error) => pageErrors.push(error.message));
  try {
    await manager.goto(service.origin);
    await manager.getByLabel('用户名').fill(service.username);
    await manager.getByLabel('密码').fill(service.password);
    await manager.getByRole('button', { name: '登录工作台' }).click();
    await manager.getByRole('button', { name: /新建活动/ }).click();
    await manager.getByLabel('活动名称').fill('虚构学术交流会');
    await manager.getByLabel('活动类型').fill('讲座');
    await manager.getByRole('button', { name: '创建并进入' }).click();
    await manager.getByRole('button', { name: '岗位与邀请' }).click();
    await manager.getByLabel('岗位名称').fill('签到');
    await manager.getByRole('button', { name: '添加岗位' }).click();
    await manager.getByRole('button', { name: '生成人员邀请' }).click();
    await expect(manager.getByRole('alert')).toContainText('当前邀请仅本机可用');
    await expect(manager.getByRole('alert')).toContainText('npm run start:lan');
    await expect(manager.locator('.invite-result img')).toHaveCount(0);
    const invite = await manager.getByLabel('本机加入链接', { exact: true }).inputValue();
    expect(new URL(invite).origin).toBe(service.origin);
    await worker.goto(invite);
    await worker.getByLabel('姓名或称呼').fill('虚构小林');
    await worker.getByRole('button', { name: '加入岗位' }).click();
    await expect(worker.getByRole('heading', { name: '签到', exact: true })).toBeVisible();
    await worker.getByRole('button', { name: '确认到岗' }).click();
    await expect(worker.locator('.personal-attendance')).toContainText('已到岗');
    await manager.getByRole('button', { name: '现场总览' }).click();
    await expect(
      manager.locator('.stats > div').filter({ hasText: '工作人员到岗' }).locator('strong'),
    ).toHaveText(/1\s*\/\s*1\s*人/);
    await manager.getByRole('checkbox', { name: '签到', exact: true }).check();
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

test('邀请二维码区分本机回环地址与可分享地址', async ({ page }) => {
  const service = await startService();
  // 地址均为虚构显示测试数据；只验证二维码和提示，不声称设备间网络连通。
  const cases = [
    { origin: 'http://192.168.50.24:3000', localOnly: false },
    { origin: 'http://localhost:3000', localOnly: true },
    { origin: 'http://127.0.0.1:3000', localOnly: true },
    { origin: 'http://127.42.8.9:3000', localOnly: true },
    { origin: 'http://[::1]:3000', localOnly: true },
    { origin: 'https://stagelink.example', localOnly: false },
  ];
  let inviteOrigin = cases[0].origin;
  try {
    const activity = await service.activity('虚构邀请地址演练', '课程测试');
    await service.station(activity.id, '虚构入口岗');
    await page.route('**/api/activities/*/stations/*/invitations/*/renew', (route) =>
      route.fulfill({
        json: {
          memberId: new URL(route.request().url()).pathname.split('/').at(-2),
          name: '虚构入口人员',
          url: inviteOrigin + '/join#token=fictional-display-only',
          expiresAt: Date.now() + 30 * 60 * 1000,
        },
      }),
    );
    await page.goto(service.origin);
    await page.getByLabel('用户名').fill(service.username);
    await page.getByLabel('密码').fill(service.password);
    await page.getByRole('button', { name: '登录工作台' }).click();
    await page.getByRole('button', { name: '虚构邀请地址演练' }).click();
    await page.getByRole('button', { name: '岗位与邀请' }).click();
    for (const item of cases) {
      inviteOrigin = item.origin;
      await page.getByRole('button', { name: '补发加入链接' }).click();
      const linkLabel = item.localOnly ? '本机加入链接' : '加入链接';
      await expect(page.getByLabel(linkLabel, { exact: true })).toHaveValue(
        item.origin + '/join#token=fictional-display-only',
      );
      const qr = page.getByAltText('虚构入口人员加入二维码');
      if (item.localOnly) {
        await expect(qr).toHaveCount(0);
        await expect(page.getByRole('alert')).toContainText('当前邀请仅本机可用');
        await expect(page.getByRole('alert')).toContainText('npm run start:lan');
        await expect(page.getByRole('alert')).toContainText('手机访问地址登录，为此人补发邀请');
        await expect(page.getByRole('button', { name: '复制本机链接', exact: true })).toBeVisible();
      } else {
        await expect(qr).toBeVisible();
        await expect(qr).toHaveAttribute('src', /^data:image\/png;base64,/);
        await expect(page.getByRole('alert')).toHaveCount(0);
        await expect(page.getByRole('button', { name: '复制链接', exact: true })).toBeVisible();
      }
    }
  } finally {
    await service.close();
  }
});

test('同岗三人独立到岗，刷新和补发不增加人数、不影响同岗别人', async ({ browser }) => {
  const service = await startService();
  const desktop = await browser.newContext();
  const phones = await Promise.all(
    Array.from({ length: 3 }, () =>
      browser.newContext({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
      }),
    ),
  );
  const manager = await desktop.newPage();
  const [workerA, workerB, replacement] = await Promise.all(phones.map((phone) => phone.newPage()));
  const pageErrors: string[] = [];
  for (const page of [manager, workerA, workerB, replacement]) {
    page.on('pageerror', (error) => pageErrors.push(error.message));
  }
  try {
    const activity = await service.activity('虚构人员到岗演练', '课程测试');
    const stationPath = '/api/activities/' + activity.id + '/stations';
    const checkIn = await service.json<{ id: string }>(
      stationPath,
      { name: '虚构签到岗' },
      service.owner,
    );
    const guide = await service.json<{ id: string }>(stationPath, { name: '虚构引导岗' }, service.owner);
    await manager.goto(service.origin);
    await manager.getByLabel('用户名').fill(service.username);
    await manager.getByLabel('密码').fill(service.password);
    await manager.getByRole('button', { name: '登录工作台' }).click();
    await manager.getByRole('button', { name: '虚构人员到岗演练' }).click();
    await manager.getByRole('button', { name: '岗位与邀请' }).click();
    const checkInInvitations = manager.locator('.invite-row[data-station-id="' + checkIn.id + '"]');
    const guideInvitations = manager.locator('.invite-row[data-station-id="' + guide.id + '"]');
    await checkInInvitations.getByLabel('本次邀请人数').fill('3');
    await checkInInvitations.getByRole('button', { name: '生成人员邀请' }).click();
    await expect(checkInInvitations.locator('[data-member-id]')).toHaveCount(3);
    const memberIds = await checkInInvitations
      .locator('[data-member-id]')
      .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-member-id')!));
    const invitations: string[] = [];
    for (const memberId of memberIds) {
      const row = checkInInvitations.locator('[data-member-id="' + memberId + '"]');
      const show = row.getByRole('button', { name: '查看加入链接' });
      if (await show.count()) await show.click();
      invitations.push(await row.getByLabel('本机加入链接', { exact: true }).inputValue());
    }
    expect(new Set(invitations).size).toBe(3);
    await guideInvitations.getByRole('button', { name: '生成人员邀请' }).click();
    await expect(guideInvitations.locator('[data-member-id]')).toHaveCount(1);
    await manager.getByRole('button', { name: '现场总览' }).click();
    const attendanceTotal = manager
      .locator('.stats > div')
      .filter({ hasText: '工作人员到岗' })
      .locator('strong');
    const checkInStatus = manager.locator('.station-row[data-station-id="' + checkIn.id + '"]');
    const guideStatus = manager.locator('.station-row[data-station-id="' + guide.id + '"]');
    await expect(attendanceTotal).toHaveText(/0\s*\/\s*4\s*人/);
    for (const [page, invitation, name] of [
      [workerA, invitations[0], '虚构小林'],
      [workerB, invitations[1], '虚构小周'],
    ] as const) {
      await page.goto(invitation);
      await page.getByLabel('姓名或称呼').fill(name);
      await page.getByRole('button', { name: '加入岗位' }).click();
      await expect(page.locator('.personal-attendance')).toContainText(name);
      await page.getByRole('button', { name: '确认到岗' }).click();
      await expect(page.locator('.personal-attendance')).toContainText('已到岗');
    }
    await expect(attendanceTotal).toHaveText(/2\s*\/\s*4\s*人/);
    await expect(checkInStatus).toContainText('到岗 2 / 3 人');
    await expect(guideStatus).toContainText('到岗 0 / 1 人');
    await expect(checkInStatus.locator('li').filter({ hasText: '虚构小林' })).toContainText('已到岗');
    await expect(checkInStatus.locator('li').filter({ hasText: '虚构小周' })).toContainText('已到岗');
    await workerB.reload();
    await expect(workerB.locator('.personal-attendance')).toContainText('已到岗');
    await manager.reload();
    await expect(attendanceTotal).toHaveText(/2\s*\/\s*4\s*人/);
    await manager.getByRole('button', { name: '岗位与邀请' }).click();
    const firstMember = checkInInvitations.locator('[data-member-id="' + memberIds[0] + '"]');
    await firstMember.getByRole('button', { name: '补发加入链接' }).click();
    const renewed = await firstMember.getByLabel('本机加入链接', { exact: true }).inputValue();
    expect(renewed).not.toBe(invitations[0]);
    await expect(checkInInvitations.locator('[data-member-id]')).toHaveCount(3);
    await expect(checkInInvitations).toContainText('到岗 2 / 3 人');
    await expect(workerA.locator('.connection')).toContainText('已连接');
    await expect(workerB.locator('.connection')).toContainText('已连接');
    await replacement.goto(renewed);
    await replacement.getByLabel('姓名或称呼').fill('虚构小林');
    await replacement.getByRole('button', { name: '加入岗位' }).click();
    await expect(replacement.locator('.personal-attendance')).toContainText('已到岗');
    await expect(workerA.locator('.connection')).toContainText('会话已失效');
    await workerB.reload();
    await expect(workerB.locator('.personal-attendance')).toContainText('虚构小周');
    await expect(workerB.locator('.connection')).toContainText('已连接');
    await manager.getByRole('button', { name: '现场总览' }).click();
    await expect(attendanceTotal).toHaveText(/2\s*\/\s*4\s*人/);
    await expect(checkInStatus).toContainText('到岗 2 / 3 人');
    expect(pageErrors).toEqual([]);
  } finally {
    await Promise.all([desktop.close(), ...phones.map((phone) => phone.close())]);
    await service.close();
  }
});

test('多岗位发令保留同一指令的独立回执，刷新后仍按岗位显示', async ({ browser }) => {
  const service = await startService();
  const desktop = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const checkInPhone = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  const guidePhone = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  const manager = await desktop.newPage();
  const checkInWorker = await checkInPhone.newPage();
  const guideWorker = await guidePhone.newPage();
  const taskText = '请确认虚构入口准备情况';
  const pageErrors: string[] = [];
  for (const page of [manager, checkInWorker, guideWorker]) {
    page.on('pageerror', (error) => pageErrors.push(error.message));
  }
  try {
    const activity = await service.activity('虚构多岗位活动', '课程测试');
    const checkIn = await service.station(activity.id, '虚构签到岗');
    const guide = await service.station(activity.id, '虚构引导岗');
    await manager.goto(service.origin);
    await manager.getByLabel('用户名').fill(service.username);
    await manager.getByLabel('密码').fill(service.password);
    await manager.getByRole('button', { name: '登录工作台' }).click();
    await manager.getByRole('button', { name: '虚构多岗位活动' }).click();
    for (const [page, invitation] of [
      [checkInWorker, checkIn.url],
      [guideWorker, guide.url],
    ] as const) {
      await page.goto(invitation);
      await page.getByLabel('姓名或称呼').fill(page === checkInWorker ? '虚构签到员' : '虚构引导员');
      await page.getByRole('button', { name: '加入岗位' }).click();
      await expect(page.getByRole('status')).toContainText('已连接');
    }
    await manager.getByRole('checkbox', { name: '虚构签到岗', exact: true }).uncheck();
    await expect(manager.getByRole('button', { name: '发布指令' })).toBeDisabled();
    await manager.getByRole('checkbox', { name: '虚构签到岗', exact: true }).check();
    await manager.getByRole('checkbox', { name: '虚构引导岗', exact: true }).check();
    await manager.getByLabel('指令内容').fill(taskText);
    await manager.getByRole('button', { name: '发布指令' }).click();
    const managerTasks = manager.locator('.task').filter({ hasText: taskText });
    const checkInTask = managerTasks.filter({ hasText: '虚构签到岗' });
    const guideTask = managerTasks.filter({ hasText: '虚构引导岗' });
    await expect(managerTasks).toHaveCount(2);
    const commandIds = await managerTasks.evaluateAll((rows) =>
      rows.map((row) => row.getAttribute('data-command-id')),
    );
    expect(commandIds[0]).toBeTruthy();
    expect(new Set(commandIds).size).toBe(1);
    expect(
      await managerTasks.evaluateAll((rows) =>
        rows.map((row) => row.getAttribute('data-station-id')).sort(),
      ),
    ).toEqual([checkIn.id, guide.id].sort());
    const pendingCount = manager
      .locator('.stats > div')
      .filter({ hasText: '待确认回执' })
      .locator('strong');
    await expect(pendingCount).toHaveText('2');
    await expect(checkInWorker.locator('.task')).toHaveCount(1);
    await expect(guideWorker.locator('.task')).toHaveCount(1);
    await checkInWorker.getByRole('button', { name: '确认收到' }).click();
    await checkInWorker.getByRole('button', { name: '报告完成' }).click();
    await expect(checkInTask).toContainText('已完成');
    await expect(guideTask).toContainText('待确认');
    await expect(pendingCount).toHaveText('1');
    await manager.reload();
    await expect(managerTasks).toHaveCount(2);
    await expect(checkInTask).toContainText('已完成');
    await expect(guideTask).toContainText('待确认');
    await manager.getByLabel('指令状态筛选').selectOption('COMPLETED');
    await expect(managerTasks).toHaveCount(1);
    await expect(checkInTask).toContainText('已完成');
    await manager.getByLabel('指令状态筛选').selectOption('PENDING');
    await expect(managerTasks).toHaveCount(1);
    await expect(guideTask).toContainText('待确认');
    await manager.getByLabel('指令状态筛选').selectOption('all');
    await expect(managerTasks).toHaveCount(2);
    await guideWorker.reload();
    await expect(guideWorker.locator('.task')).toHaveCount(1);
    await expect(guideWorker.getByRole('button', { name: '确认收到' })).toBeEnabled();
    await expect(guideWorker.getByText('虚构签到岗', { exact: true })).toHaveCount(0);
    expect(pageErrors).toEqual([]);
  } finally {
    await Promise.all([desktop.close(), checkInPhone.close(), guidePhone.close()]);
    await service.close();
  }
});

for (const recovery of ['只读核实', '人工重试'] as const) {
  test('多岗位发令回复丢失，刷新后' + recovery, async ({ page }) => {
    const service = await startService();
    try {
      const activity = await service.activity('虚构迎新活动', '迎新');
      await service.station(activity.id, '虚构引导');
      await service.station(activity.id, '虚构签到');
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
      await page.getByRole('button', { name: '虚构迎新活动' }).click();
      await page.getByRole('checkbox', { name: '虚构引导', exact: true }).check();
      await page.getByRole('checkbox', { name: '虚构签到', exact: true }).check();
      await page.getByLabel('指令内容').fill('确认虚构引导路线');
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
      await expect(page.getByRole('heading', { name: '确认虚构引导路线' })).toHaveCount(2);
      const commandIds = await page
        .locator('.task')
        .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-command-id')));
      expect(commandIds[0]).toBeTruthy();
      expect(new Set(commandIds).size).toBe(1);
    } finally {
      await page.close();
      await service.close();
    }
  });
}

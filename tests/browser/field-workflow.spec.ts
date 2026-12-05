import { expect, test, type Page } from '@playwright/test';
import { startService } from '../fixtures/service.js';

function openStation(page: Page, name: string) {
  return page.getByRole('button', { name: '查看' + name + '详情', exact: true }).click();
}

test('小组测试站按需提示负责人注册码并保留已填账号和密码', async ({ page }) => {
  const registrationCode = '虚构测试组专用';
  const service = await startService({ managerRegistrationCode: registrationCode });
  try {
    await page.goto(service.origin + '/register');
    const code = page.getByLabel('负责人注册码', { exact: true });
    const username = page.getByLabel('用户名', { exact: true });
    const password = page.getByLabel('密码', { exact: true });
    const submit = page.getByRole('button', { name: '注册并进入工作台' });
    await expect(code).toHaveCount(0);
    await username.fill('虚构现场负责人');
    await password.fill(service.password);
    await submit.click();
    await expect(code).toBeFocused();
    await expect(username).toHaveValue('虚构现场负责人');
    await expect(password).toHaveValue(service.password);
    await code.fill('虚构的错误注册码');
    await submit.click();
    await expect(page.getByRole('alert')).toContainText('注册码有误');
    await code.fill(registrationCode);
    await submit.click();
    await expect(page.getByRole('heading', { name: '活动工作台' })).toBeVisible();

    const activity = await service.activity('虚构试用活动', '讲座');
    const station = await service.station(activity.id, '虚构岗位');
    await station.join();
  } finally {
    await page.close();
    await service.close();
  }
});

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
    const activities = await page.request.get(service.origin + '/api/activities?role=manager');
    expect(await activities.json()).toMatchObject([{ name: '虚构的首场讲座', startsAt: null }]);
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

test('用中文日历和时刻选择开始时间，成对校验并保存本地时刻', async ({ browser }) => {
  const service = await startService();
  const context = await browser.newContext({ timezoneId: 'America/Los_Angeles' });
  const page = await context.newPage();
  const name = '虚构跨时区讲座';
  try {
    await page.goto(service.origin);
    await page.getByLabel('用户名').fill(service.username);
    await page.getByLabel('密码').fill(service.password);
    await page.getByRole('button', { name: '登录工作台' }).click();
    await page.getByRole('button', { name: /新建活动/ }).click();
    await page.getByLabel('活动名称').fill(name);
    const date = page.getByRole('button', { name: /开始日期/ });
    const time = page.getByRole('button', { name: /开始时刻/ });
    const calendar = page.getByRole('dialog', { name: '选择日期' });
    const clock = page.getByRole('dialog', { name: '选择时间' });
    const submit = page.getByRole('button', { name: '创建并进入' });

    async function chooseDate(month = 1, day = 15) {
      await date.click({ position: { x: 10, y: 18 } });
      await calendar.getByLabel('年份').fill('2027');
      await calendar.getByLabel('年份').press('Tab');
      await calendar.getByLabel('月份').selectOption(String(month));
      await calendar.getByRole('button', { name: `2027年${month}月${day}日`, exact: true }).click();
      await expect(calendar).toBeHidden();
    }

    await date.focus();
    await expect(date).toContainText('选择日期');
    await date.press('Enter');
    await expect(calendar).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(date).toBeFocused();
    await expect(date).toContainText('选择日期');
    await chooseDate();
    await submit.click();
    await expect(time).toBeFocused();
    await expect(time).toContainText('选择时间');
    await date.click();
    await calendar.getByRole('button', { name: /清除/ }).click();
    await expect(date).toContainText('选择日期');

    await time.click();
    await clock.getByLabel('小时').selectOption('18');
    await clock.getByLabel('分钟').selectOption('30');
    await clock.getByRole('button', { name: '确定' }).click();
    await expect(time).toContainText('18:30');
    await time.click();
    await clock.getByLabel('小时').selectOption('09');
    await clock.getByRole('button', { name: '取消' }).click();
    await expect(time).toContainText('18:30');
    await submit.click();
    await expect(date).toBeFocused();
    await chooseDate(3, 14);
    await time.click();
    await clock.getByLabel('小时').selectOption('02');
    await clock.getByRole('button', { name: '确定' }).click();
    await submit.click();
    await expect(page.getByRole('alert')).toContainText('该时刻在当前时区不存在');
    await expect(time).toBeFocused();
    expect(await service.json('/api/activities', undefined, service.owner)).toEqual([]);
    await time.click();
    await clock.getByLabel('小时').selectOption('18');
    await clock.getByRole('button', { name: '确定' }).click();
    await chooseDate();
    await submit.click();

    await expect(page.getByRole('heading', { name })).toBeVisible();
    await page.reload();
    await expect(page.locator('.activity-info')).toContainText('18:30');
    expect(await service.json('/api/activities', undefined, service.owner)).toMatchObject([
      { name, startsAt: '2027-01-16T02:30:00.000Z' },
    ]);
  } finally {
    await context.close();
    await service.close();
  }
});

test('接单截止时间按服务器当前时刻校验，修改后按本地所选分钟发布', async ({ browser }) => {
  const service = await startService();
  const context = await browser.newContext({ timezoneId: 'Asia/Shanghai', locale: 'zh-CN' });
  const page = await context.newPage();
  const content = '请核对虚构讲座签到名单';
  try {
    const activity = await service.activity('虚构限时签到讲座', '讲座');
    await service.station(activity.id, '签到');
    service.at(Date.parse('2026-12-03T18:54:27+08:00'));
    await page.clock.setFixedTime(new Date('2026-12-03T19:09:27+08:00'));
    await page.goto(service.origin + '/?activity=' + activity.id);
    await page.getByLabel('用户名').fill(service.username);
    await page.getByLabel('密码').fill(service.password);
    await page.getByRole('button', { name: '登录工作台' }).click();
    const date = page.getByRole('button', { name: /^截止日期/ });
    const time = page.getByRole('button', { name: /^截止时刻/ });
    const publish = page.getByRole('button', { name: '发布指令' });
    const instructions = page.getByLabel('指令内容');
    const error = page.locator('.publish').getByRole('alert');
    const snapshotUrl = service.origin + '/api/activities/' + activity.id + '/snapshot?role=manager';

    async function chooseTime(minute: string) {
      await time.click();
      const dialog = page.getByRole('dialog', { name: '选择时间' });
      await dialog.getByLabel('小时').selectOption('18');
      await dialog.getByLabel('分钟').selectOption(minute);
      await dialog.getByRole('button', { name: '确定' }).click();
    }

    await instructions.fill(content);
    await date.click({ position: { x: 12, y: 16 } });
    const calendar = page.getByRole('dialog', { name: '选择日期' });
    await calendar.getByRole('button', { name: '2026年12月3日', exact: true }).click();
    await publish.click();
    await expect(error).toContainText('截止');
    await expect(time).toBeFocused();
    await chooseTime('54');
    await publish.click();
    await expect(error).toContainText('18:54');
    await expect(instructions).toHaveValue(content);
    await expect(time).toContainText('18:54');
    expect(await (await page.request.get(snapshotUrl)).json()).toMatchObject({ tasks: [] });

    await chooseTime('55');
    await publish.click();
    await openStation(page, '签到');
    const task = page.locator('.task').filter({ hasText: content });
    await expect(task).toContainText('18:55');
    await expect(instructions).toHaveValue('');
    await expect(date).toContainText('选择日期');
    await expect(time).toContainText('选择时间');
    expect(await (await page.request.get(snapshotUrl)).json()).toMatchObject({
      tasks: [{ text: content, ackDeadline: Date.parse('2026-12-03T10:55:00Z'), state: 'PENDING' }],
    });
    await page.reload();
    await openStation(page, '签到');
    await expect(task).toContainText('18:55');
  } finally {
    await context.close();
    await service.close();
  }
});

test('旧服务下快捷截止时间能跨午夜，服务端拒绝后可原地修改发布', async ({ browser }) => {
  const service = await startService();
  const context = await browser.newContext({ timezoneId: 'Asia/Shanghai', locale: 'zh-CN' });
  const page = await context.newPage();
  try {
    await page.routeWebSocket('**/ws?*', (client) => {
      const upstream = client.connectToServer();
      upstream.onMessage((data) => {
        const frame = JSON.parse(String(data));
        if (frame.type === 'snapshot') {
          delete frame.serverTime;
          client.send(JSON.stringify(frame));
        } else client.send(data);
      });
    });
    const activity = await service.activity('虚构跨日讲座', '讲座');
    await service.station(activity.id, '签到');
    const now = new Date('2026-12-03T23:58:00+08:00');
    service.at(now.getTime());
    await page.clock.setFixedTime(now);
    await page.goto(service.origin + '/?activity=' + activity.id);
    await page.getByLabel('用户名').fill(service.username);
    await page.getByLabel('密码').fill(service.password);
    await page.getByRole('button', { name: '登录工作台' }).click();
    const content = '请核对虚构夜场签到名单';
    const instructions = page.getByLabel('指令内容');
    const publish = page.getByRole('button', { name: '发布指令' });
    const deadlineTime = page.getByRole('button', { name: /^截止时刻/ });
    const error = page.locator('.publish-deadline').getByRole('alert');
    await instructions.fill(content);
    await page.getByRole('button', { name: '5 分钟后' }).click();
    await expect(page.getByRole('button', { name: /^截止日期/ })).toContainText('2026年12月4日');
    await expect(deadlineTime).toContainText('00:03');
    service.at(Date.parse('2026-12-04T00:03:01+08:00'));
    await publish.click();
    await expect(error).toContainText('00:03');
    await expect(instructions).toHaveValue(content);
    await expect(deadlineTime).toContainText('00:03');

    await deadlineTime.click();
    const clock = page.getByRole('dialog', { name: '选择时间' });
    await clock.getByLabel('分钟').selectOption('09');
    await clock.getByRole('button', { name: '确定' }).click();
    await expect(error).toHaveCount(0);
    await publish.click();
    await openStation(page, '签到');
    const task = page.locator('.task').filter({ hasText: content });
    await expect(task).toContainText('00:09');
    const snapshot = await page.request.get(
      service.origin + '/api/activities/' + activity.id + '/snapshot?role=manager',
    );
    expect(await snapshot.json()).toMatchObject({
      tasks: [{ text: content, ackDeadline: Date.parse('2026-12-03T16:09:00Z') }],
    });
  } finally {
    await context.close();
    await service.close();
  }
});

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
  const duty = '核对虚构签到名册，向负责人报告入口排队情况。';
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
    const invitationsTab = manager.getByRole('button', { name: '岗位与邀请' });
    await expect(invitationsTab).toHaveAttribute('aria-current', 'page');
    await manager.reload();
    await expect(invitationsTab).toHaveAttribute('aria-current', 'page');
    await manager.getByRole('button', { name: '现场总览' }).click();
    await expect(manager.locator('.station-row')).toHaveCount(0);
    const allStaff = manager.getByRole('group', { name: '工作人员到岗' });
    await expect(allStaff).toHaveCount(0);
    await expect(manager.getByText(/到岗\s+\d+\s*\/\s*\d+\s*人/)).toHaveCount(0);
    await manager.getByRole('button', { name: '添加第一个岗位' }).click();
    await manager.getByLabel('岗位名称').fill('签到');
    await manager.getByLabel('岗位职责').fill(duty);
    await manager.getByRole('button', { name: '添加岗位' }).click();
    await expect(manager.locator('.invite-row')).toContainText('签到');
    await manager.getByRole('button', { name: '现场总览' }).click();
    await expect(manager.getByRole('button', { name: '查看签到详情' })).toContainText('到岗 0 / 0 人');
    await expect(allStaff).toContainText('已到 0 / 应到 0 人');
    await manager.getByRole('button', { name: '岗位与邀请' }).click();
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
    await expect(worker.getByText('岗位职责：' + duty, { exact: true })).toBeVisible();
    await worker.goto(service.origin + '/station?view=records');
    const workerTabs = worker.getByRole('navigation', { name: '活动视图' });
    await expect(workerTabs.getByRole('button', { name: '岗位任务' })).toHaveAttribute('aria-current', 'page');
    await expect(workerTabs.getByRole('button', { name: '岗位对讲' })).toBeVisible();
    await expect(workerTabs.getByRole('button')).toHaveCount(2);
    await expect(worker.getByRole('heading', { name: '执行记录' })).toHaveCount(0);
    await expect(worker.getByRole('group', { name: '工作人员到岗' })).toHaveCount(0);
    await worker.getByRole('button', { name: '确认本人到岗' }).click();
    await expect(worker.locator('.personal-attendance')).toContainText('已到岗');
    await manager.getByRole('button', { name: '现场总览' }).click();
    await expect(manager.locator('.station-row')).toContainText('到岗 1 / 1 人');
    await manager.getByLabel('目标岗位').selectOption({ label: '签到' });
    await manager.getByLabel('指令内容').fill(taskText);
    await manager.getByRole('button', { name: '发布指令' }).click();
    await expect(manager.locator('.task')).toHaveCount(0);
    await openStation(manager, '签到');
    const managerTask = manager.locator('.task').filter({ hasText: taskText });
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
    await manager.getByRole('button', { name: '生成人员邀请' }).click();
    const [worker] = await Promise.all([
      context.waitForEvent('page'),
      manager.getByRole('link', { name: '在新标签页打开' }).click(),
    ]);
    await worker.getByLabel('姓名或称呼').fill('虚构签到员');
    await worker.getByRole('button', { name: '加入岗位' }).click();
    await expect(worker).toHaveURL(service.origin + '/station');
    await expect(worker.getByText('现场工作人员', { exact: true })).toBeVisible();
    await expect(worker.getByRole('button', { name: '发布指令' })).toHaveCount(0);
    await expect(manager.getByText('活动负责人', { exact: true })).toBeVisible();

    const taskText = '请核对入口签到名单';
    await manager.getByRole('button', { name: '现场总览' }).click();
    await manager.getByLabel('目标岗位').selectOption({ label: '入口签到' });
    await manager.getByLabel('指令内容').fill(taskText);
    await manager.getByRole('button', { name: '发布指令' }).click();
    await openStation(manager, '入口签到');
    const managerTask = manager.locator('.task').filter({ hasText: taskText });
    const workerTask = worker.getByRole('article').filter({ hasText: taskText });
    await workerTask.getByRole('button', { name: '确认收到' }).click();
    await expect(managerTask).toContainText('已确认');

    await Promise.all([manager.reload(), worker.reload()]);
    await openStation(manager, '入口签到');
    await expect(manager.getByText('活动负责人', { exact: true })).toBeVisible();
    await expect(worker.getByText('现场工作人员', { exact: true })).toBeVisible();
    await expect(workerTask.getByRole('button', { name: '报告完成' })).toBeEnabled();
    await expect(managerTask).toContainText('已确认');

    await worker.getByRole('button', { name: '退出', exact: true }).click();
    await expect(worker.getByText('现场工作人员', { exact: true })).toHaveCount(0);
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
  let expiresAt = 0;
  let snapshotClock: 'server' | 'hold' | 'legacy' = 'server';
  try {
    const activity = await service.activity('虚构邀请地址演练', '课程测试');
    await service.station(activity.id, '虚构入口岗');
    await page.clock.install({ time: service.now() + 7 * 86400000 });
    await page.routeWebSocket('**/ws?*', (client) => {
      const upstream = client.connectToServer();
      upstream.onMessage((data) => {
        const frame = JSON.parse(String(data));
        if (frame.type === 'snapshot') {
          if (snapshotClock === 'hold') return;
          if (snapshotClock === 'legacy') {
            delete frame.serverTime;
            client.send(JSON.stringify(frame));
            return;
          }
        }
        client.send(data);
      });
    });
    await page.route(
      (url) => url.pathname.endsWith('/renew'),
      async (route) => {
        const response = await route.fetch();
        const invite = await response.json();
        expiresAt = invite.expiresAt;
        await route.fulfill({
          response,
          json: {
            ...invite,
            name: '虚构入口人员',
            url: inviteOrigin + '/join#token=fictional-display-only',
          },
        });
      },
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
        await expect(page.getByText('手机打不开链接？')).toHaveCount(0);
        await expect(qr).toHaveCount(0);
        await expect(page.getByRole('alert')).toContainText('当前邀请仅本机可用');
        await expect(page.getByRole('alert')).toContainText('npm run start:lan');
        await expect(page.getByRole('alert')).toContainText('手机访问地址登录，为此人补发邀请');
        await expect(page.getByRole('button', { name: '复制本机链接', exact: true })).toBeVisible();
      } else {
        await page.getByText('手机打不开链接？').click();
        await expect(page.getByLabel('手机连接测试地址')).toHaveValue(item.origin + '/api/health');
        await expect(qr).toBeVisible();
        await expect(qr).toHaveAttribute('src', /^data:image\/png;base64,/);
        await expect(page.getByRole('alert')).toHaveCount(0);
        await expect(page.getByRole('button', { name: '复制链接', exact: true })).toBeVisible();
      }
    }
    snapshotClock = 'hold';
    await page.clock.setSystemTime(service.now() - 7 * 86400000);
    await page.clock.fastForward(expiresAt - service.now() + 1000);
    await expect(page.getByRole('alert')).toContainText('邀请已过期');
    await expect(page.getByText('邀请已过期，请补发', { exact: true })).toBeVisible();
    await expect(page.getByAltText('虚构入口人员加入二维码')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '复制链接', exact: true })).toBeDisabled();
    await expect(page.getByRole('link', { name: '在新标签页打开' })).toHaveCount(0);
    snapshotClock = 'legacy';
    await page.clock.setSystemTime(service.now() + 7 * 86400000);
    await service.restart();
    await expect(page.getByRole('button', { name: '复制链接', exact: true })).toBeEnabled();
    await expect(page.getByAltText('虚构入口人员加入二维码')).toBeVisible();
    await expect(page.getByText('邀请已过期，请补发', { exact: true })).toHaveCount(0);
    service.at(expiresAt + 1000);
    snapshotClock = 'server';
    await expect(page.getByRole('button', { name: '复制链接', exact: true })).toBeDisabled();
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
    const checkInStatus = manager.locator('.station-row[data-station-id="' + checkIn.id + '"]');
    const guideStatus = manager.locator('.station-row[data-station-id="' + guide.id + '"]');
    const allStaff = manager.getByRole('group', { name: '工作人员到岗' });
    await expect(allStaff).toContainText('已到 0 / 应到 4 人');
    await expect(checkInStatus).toContainText('到岗 0 / 3 人');
    await expect(guideStatus).toContainText('到岗 0 / 1 人');
    for (const [page, invitation, name] of [
      [workerA, invitations[0], '虚构小林'],
      [workerB, invitations[1], '虚构小周'],
    ] as const) {
      await page.goto(invitation);
      await page.getByLabel('姓名或称呼').fill(name);
      await page.getByRole('button', { name: '加入岗位' }).click();
      await expect(page.locator('.personal-attendance')).toContainText(name);
      await page.getByRole('button', { name: '确认本人到岗' }).click();
      await expect(page.locator('.personal-attendance')).toContainText('已到岗');
    }
    await expect(checkInStatus).toContainText('到岗 2 / 3 人');
    await expect(guideStatus).toContainText('到岗 0 / 1 人');
    await expect(allStaff).toContainText('已到 2 / 应到 4 人');
    await openStation(manager, '虚构签到岗');
    const rosterToggle = checkInStatus.locator('summary').filter({ hasText: '到岗名单' });
    await expect(checkInStatus.getByRole('list', { name: '到岗名单' })).toHaveCount(0);
    await rosterToggle.click();
    await expect(checkInStatus.getByRole('list', { name: '到岗名单' })).toBeVisible();
    await expect(checkInStatus.locator('li').filter({ hasText: '虚构小林' })).toContainText('已到岗');
    await expect(checkInStatus.locator('li').filter({ hasText: '虚构小周' })).toContainText('已到岗');
    await manager.getByLabel('目标岗位').selectOption(checkIn.id);
    await manager.getByLabel('指令内容').fill('核对虚构名册');
    await manager.getByRole('button', { name: '发布指令' }).click();
    const task = checkInStatus.locator('.task').filter({ hasText: '核对虚构名册' });
    const pending = task.getByLabel('未回执人员');
    const taskToggle = checkInStatus.locator('summary').filter({ hasText: '指令与回执' });
    await taskToggle.click();
    await expect(task).toBeHidden();
    await expect(checkInStatus.getByRole('list', { name: '到岗名单' })).toBeVisible();
    await taskToggle.click();
    await rosterToggle.click();
    await expect(task).toBeVisible();
    await expect(pending).toContainText('虚构小林');
    await expect(pending).toContainText('虚构小周');
    await workerA.getByRole('button', { name: '确认收到' }).click();
    await workerA.getByRole('button', { name: '报告完成' }).click();
    await expect(task).toContainText('已完成');
    await expect(pending).toContainText('虚构小周');
    await expect(pending).not.toContainText('虚构小林');
    await workerB.reload();
    await expect(workerB.locator('.personal-attendance')).toContainText('已到岗');
    await workerB.getByRole('button', { name: '确认收到' }).click();
    await expect(task.getByLabel('已回执人员')).toContainText('虚构小周');
    await expect(pending).not.toContainText('虚构小周');
    await manager.reload();
    await expect(checkInStatus).toContainText('到岗 2 / 3 人');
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
    await expect(workerA.getByRole('alert')).toContainText('会话已失效');
    await expect(workerA.getByRole('heading', { name: '加入执行岗位' })).toBeVisible();
    await expect(workerA.getByRole('button', { name: '确认本人到岗' })).toHaveCount(0);
    await workerB.reload();
    await expect(workerB.locator('.personal-attendance')).toContainText('虚构小周');
    await expect(workerB.locator('.connection')).toContainText('已连接');
    await manager.getByRole('button', { name: '现场总览' }).click();
    await expect(checkInStatus).toContainText('到岗 2 / 3 人');
    await manager.getByRole('button', { name: '岗位与邀请' }).click();
    await expect(firstMember.getByRole('button', { name: '撤回名额' })).toHaveCount(0);
    const unused = checkInInvitations.locator('[data-member-id="' + memberIds[2] + '"]');
    await unused.getByRole('button', { name: '撤回名额' }).click();
    await unused.getByRole('button', { name: '保留名额' }).click();
    await unused.getByRole('button', { name: '撤回名额' }).click();
    await unused.getByRole('button', { name: '确认撤回' }).click();
    await expect(unused).toHaveCount(0);
    await manager.getByRole('button', { name: '现场总览' }).click();
    await expect(checkInStatus).toContainText('到岗 2 / 2 人');
    await expect(allStaff).toContainText('已到 2 / 应到 3 人');
    expect(pageErrors).toEqual([]);
  } finally {
    await Promise.all([desktop.close(), ...phones.map((phone) => phone.close())]);
    await service.close();
  }
});

test('岗位成员关页或总控重连，岗位到岗数保持一致', async ({ page, browser }) => {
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
    const row = page.locator('.station-row[data-station-id="' + station.id + '"]');
    await openStation(page, '入口签到');
    await expect(row).toContainText('当前无岗位终端连接');
    await expect(row).toContainText('到岗 0 / 1 人');
    for (const title of ['在线且已准备', '待确认回执']) {
      await expect(page.getByText(title, { exact: true })).toHaveCount(0);
    }
    const worker = await stationContext.newPage();
    await worker.goto(station.url);
    await worker.getByLabel('姓名或称呼').fill('虚构签到员');
    await worker.getByRole('button', { name: '加入岗位' }).click();
    await expect(row).toContainText('有岗位终端连接');
    await expect(row).toContainText('到岗 0 / 1 人');
    await worker.getByRole('button', { name: '确认本人到岗' }).click();
    await expect(row).toContainText('到岗 1 / 1 人');
    await worker.close();
    const allStaff = page.getByRole('group', { name: '工作人员到岗' });
    await expect(row).toContainText('当前无岗位终端连接');
    await expect(allStaff).toContainText('已到 1 / 应到 1 人');
    const rejoined = await stationContext.newPage();
    await rejoined.goto(service.origin + '/station');
    await expect(rejoined.locator('.personal-attendance')).toContainText('已到岗');
    await expect(row).toContainText('到岗 1 / 1 人');

    managerOffline = true;
    await disconnectManager();
    await expect(page.locator('.connection')).not.toHaveText('已连接');
    await expect(row).toContainText('岗位连接情况待同步');
    await expect(row).toContainText('到岗 1 / 1 人');
    managerOffline = false;
    await expect(page.locator('.connection')).toHaveText('已连接', { timeout: 20_000 });
    await expect(row).toContainText('到岗 1 / 1 人');
    await expect(allStaff).toContainText('已到 1 / 应到 1 人');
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
      await worker.getByLabel('姓名或称呼').fill(worker === suppliesPage ? '虚构物资员' : '虚构签到员');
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
    await openStation(manager, '签到');
    await openStation(manager, '物资');
    const registrationTask = manager.locator('.station-row[data-station-id="' + registration.id + '"] .task');
    const suppliesTask = manager.locator('.station-row[data-station-id="' + supplies.id + '"] .task');
    await expect(registrationTask).toContainText(instruction);
    await expect(suppliesTask).toContainText(instruction);
    await registrationPage.getByRole('button', { name: '确认收到' }).click();
    await registrationPage.getByRole('button', { name: '报告完成' }).click();
    await expect(registrationTask).toContainText('已完成');
    await suppliesPage.getByRole('button', { name: '确认收到' }).click();
    await suppliesPage.getByRole('button', { name: '报告困难' }).click();
    await suppliesPage.getByLabel('困难说明').fill('还缺十个资料袋');
    await suppliesPage.getByRole('button', { name: '提交困难' }).click();
    await expect(suppliesTask).toContainText('还缺十个资料袋');
    await expect(suppliesTask).toContainText('上报人：虚构物资员');
    const dispatchIssues = manager.getByRole('complementary', { name: '所选岗位待处理情况' });
    await expect(dispatchIssues).toContainText('上报人：虚构物资员 · 上报于');
    await expect(dispatchIssues).toContainText('还缺十个资料袋');
    await manager.getByRole('checkbox', { name: '物资', exact: true }).uncheck();
    await expect(dispatchIssues).toHaveCount(0);
    await manager.getByRole('checkbox', { name: '物资', exact: true }).check();
    await expect(registrationPage.getByText('还缺十个资料袋')).toHaveCount(0);
    await suppliesPage.reload();
    await expect(suppliesPage.getByText('还缺十个资料袋')).toBeVisible();
    expect(await suppliesPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await suppliesPage.getByRole('button', { name: '恢复执行' }).click();
    await suppliesPage.getByRole('button', { name: '报告完成' }).click();
    await expect(registrationTask).toContainText('已完成');
    await expect(suppliesTask).toContainText('已完成');
    await expect(dispatchIssues).toHaveCount(0);
    await manager.getByRole('button', { name: '执行记录' }).click();
    await expect(manager.getByRole('listitem').filter({ hasText: '还缺十个资料袋' })).toHaveCount(1);
  } finally {
    await Promise.all([first.close(), second.close(), manager.close()]);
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
    await manager.getByRole('button', { name: '多岗位', exact: true }).click();
    await expect(manager.getByRole('button', { name: '发布指令' })).toBeDisabled();
    await manager.getByRole('checkbox', { name: '虚构签到岗', exact: true }).check();
    await manager.getByRole('checkbox', { name: '虚构引导岗', exact: true }).check();
    await manager.getByLabel('指令内容').fill(taskText);
    await manager.getByRole('button', { name: '发布指令' }).click();
    await expect(manager.locator('.task')).toHaveCount(0);
    await openStation(manager, '虚构签到岗');
    await openStation(manager, '虚构引导岗');
    const checkInRow = manager.locator('.station-row[data-station-id="' + checkIn.id + '"]');
    const guideRow = manager.locator('.station-row[data-station-id="' + guide.id + '"]');
    const checkInTask = checkInRow.locator('.task');
    const guideTask = guideRow.locator('.task');
    await expect(checkInTask).toContainText(taskText);
    await expect(checkInTask).toHaveAttribute('data-command-id', /.+/);
    const commandId = (await checkInTask.getAttribute('data-command-id'))!;
    await expect(guideTask).toHaveAttribute('data-command-id', commandId);
    await expect(checkInTask.getByLabel('未回执人员')).toContainText('虚构签到员');
    await expect(guideTask.getByLabel('未回执人员')).toContainText('虚构引导员');
    for (const worker of [checkInWorker, guideWorker]) {
      await expect(worker.locator('.task')).toHaveCount(1);
      await expect(worker.locator('.task')).toHaveAttribute('data-command-id', commandId);
    }
    await checkInWorker.getByRole('button', { name: '确认收到' }).click();
    await checkInWorker.getByRole('button', { name: '报告完成' }).click();
    await expect(checkInTask).toContainText('已完成');
    await expect(guideTask).toContainText('待确认');
    await expect(checkInTask.getByLabel('已回执人员')).toContainText('虚构签到员');
    await expect(guideTask.getByLabel('未回执人员')).toContainText('虚构引导员');
    // 总控和两个岗位都保留原页面，等待服务重启后的新订阅快照。
    const resynced = [manager, checkInWorker, guideWorker].map((page) =>
      page.waitForEvent('websocket').then((socket) =>
        socket.waitForEvent('framereceived', {
          predicate: ({ payload }) => JSON.parse(String(payload)).type === 'snapshot',
        }),
      ),
    );
    await Promise.all([Promise.all(resynced), service.restart()]);
    await expect(checkInTask).toContainText('已完成');
    await expect(guideTask).toContainText('待确认');
    await expect(checkInWorker.locator('.task')).toHaveCount(1);
    await expect(checkInWorker.locator('.task')).toContainText('已完成');
    await expect(guideWorker.locator('.task')).toHaveCount(1);
    await expect(guideWorker.getByRole('button', { name: '确认收到' })).toBeEnabled();
    await manager.reload();
    await openStation(manager, '虚构签到岗');
    await openStation(manager, '虚构引导岗');
    await expect(checkInTask).toContainText('已完成');
    await expect(guideTask).toContainText('待确认');
    await checkInRow.getByLabel('指令状态筛选').selectOption('PENDING');
    await expect(checkInTask).toHaveCount(0);
    await expect(guideTask).toContainText('待确认');
    await checkInRow.getByLabel('指令状态筛选').selectOption('all');
    await expect(checkInTask).toContainText('已完成');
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
      await page.getByRole('button', { name: '多岗位', exact: true }).click();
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
      await openStation(page, '虚构引导');
      await openStation(page, '虚构签到');
      const tasks = page.locator('.task').filter({ hasText: '确认虚构引导路线' });
      await expect(tasks).toHaveCount(2);
      await expect(tasks.first()).toHaveAttribute('data-command-id', /.+/);
      const id = (await tasks.first().getAttribute('data-command-id'))!;
      await expect(tasks.last()).toHaveAttribute('data-command-id', id);
      await expect(tasks.first()).toContainText('待确认');
      await expect(tasks.last()).toContainText('待确认');
    } finally {
      await page.close();
      await service.close();
    }
  });
}

test('人员邀请超过 3 人时自动折叠，支持展开全部、收起名单与只展开刚生成的一条', async ({ page }) => {
  const service = await startService();
  try {
    const activity = await service.activity('虚构批量邀请折叠演练', '课程测试');
    const stationPath = '/api/activities/' + activity.id + '/stations';
    const checkIn = await service.json<{ id: string }>(
      stationPath,
      { name: '虚构签到岗' },
      service.owner,
    );
    const guide = await service.json<{ id: string }>(stationPath, { name: '虚构引导岗' }, service.owner);
    await page.goto(service.origin);
    await page.getByLabel('用户名').fill(service.username);
    await page.getByLabel('密码').fill(service.password);
    await page.getByRole('button', { name: '登录工作台' }).click();
    await page.getByRole('button', { name: '虚构批量邀请折叠演练' }).click();
    await page.getByRole('button', { name: '岗位与邀请' }).click();

    const checkInCard = page.locator('.invite-row[data-station-id="' + checkIn.id + '"]');
    const guideCard = page.locator('.invite-row[data-station-id="' + guide.id + '"]');

    await checkInCard.getByLabel('本次邀请人数').fill('6');
    await checkInCard.getByRole('button', { name: '生成人员邀请' }).click();
    await expect(checkInCard).toContainText('仅展开当前 1 条，其余 5 人已折叠');
    await expect(checkInCard.locator('[data-member-id]')).toHaveCount(1);
    await expect(checkInCard.getByLabel('本机加入链接', { exact: true })).toBeVisible();

    await checkInCard.getByRole('button', { name: '全部收起' }).click();
    await expect(checkInCard).toContainText('已折叠 6 人');
    await expect(checkInCard.locator('[data-member-id]')).toHaveCount(0);

    await guideCard.getByLabel('本次邀请人数').fill('2');
    await guideCard.getByRole('button', { name: '生成人员邀请' }).click();
    await expect(guideCard.locator('[data-member-id]')).toHaveCount(2);

    const expand = checkInCard.getByRole('button', { name: '展开全部 6 人' });
    await expand.click();
    await expect(checkInCard.locator('[data-member-id]')).toHaveCount(6);
    const member = checkInCard.locator('[data-member-id]').filter({ hasText: '待加入人员 2' });
    const withdraw = member.getByRole('button', { name: '撤回名额' });
    const confirm = member.getByRole('button', { name: '确认撤回' });
    await withdraw.click();
    await expect(confirm).toBeVisible();
    await checkInCard.getByRole('button', { name: '收起名单', exact: true }).click();
    await expect(checkInCard.locator('[data-member-id]')).toHaveCount(0);
    await expand.click();
    await expect(withdraw).toBeVisible();
    await expect(confirm).toHaveCount(0);
    await withdraw.click();
    await confirm.click();
    await expect(member).toHaveCount(0);
    await expect(checkInCard.locator('[data-member-id]')).toHaveCount(5);
    await expect(checkInCard).toContainText('未到岗 5');
    await expect(guideCard.locator('[data-member-id]')).toHaveCount(2);
    await expect(guideCard).toContainText('未到岗 2');

    await page.reload();
    await expect(checkInCard).toContainText('已折叠 5 人');
    await expect(checkInCard.locator('[data-member-id]')).toHaveCount(0);
    await expect(guideCard.locator('[data-member-id]')).toHaveCount(2);
    await guideCard.getByRole('button', { name: '收起名单', exact: true }).click();
    await expect(guideCard.locator('[data-member-id]')).toHaveCount(0);
  } finally {
    await page.close();
    await service.close();
  }
});

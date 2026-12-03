import { expect, test } from '@playwright/test';
import { startService } from '../fixtures/service.js';

for (const legacy of [false, true]) {
  test(
    legacy ? '旧服务补发的到期时间提前时收起旧二维码' : '同一毫秒补发后其他标签收起旧二维码',
    async ({ context, page }) => {
      const service = await startService();
      try {
        const activity = await service.activity('虚构校赛', '比赛');
        await service.station(activity.id, '虚构检录岗');
        if (legacy) {
          await context.routeWebSocket('**/ws?*', (client) => {
            const upstream = client.connectToServer();
            upstream.onMessage((data) => {
              const frame = JSON.parse(String(data));
              if (frame.type === 'snapshot') {
                for (const member of frame.snapshot.staff) delete member.inviteVersion;
                client.send(JSON.stringify(frame));
              } else client.send(data);
            });
          });
        }
        await context.route((url) => url.pathname.endsWith('/renew'), async (route) => {
          const response = await route.fetch();
          const invite = await response.json();
          invite.url = 'https://stagelink.example' + new URL(invite.url).hash;
          if (legacy) delete invite.inviteVersion;
          await route.fulfill({ response, json: invite });
        });

        const address = service.origin + '/?activity=' + activity.id + '&view=stations';
        await page.goto(address);
        await page.getByLabel('用户名').fill(service.username);
        await page.getByLabel('密码').fill(service.password);
        await page.getByRole('button', { name: '登录工作台' }).click();
        const renew = { name: '补发加入链接' };
        await page.getByRole('button', renew).click();
        const qr = page.getByRole('img', { name: /加入二维码/ });
        await expect(qr).toBeVisible();
        const second = await context.newPage();
        await second.goto(address);
        if (legacy) service.at(service.now() - 60_000);
        await second.getByRole('button', renew).click();
        await expect(second.getByRole('img', { name: /加入二维码/ })).toBeVisible();
        await expect(page.getByText('这份邀请已被替换，请使用最新补发的链接。')).toBeVisible();
        await expect(qr).toHaveCount(0);
        await expect(page.getByRole('button', { name: '复制链接', exact: true })).toHaveCount(0);
      } finally {
        await service.close();
      }
    },
  );
}

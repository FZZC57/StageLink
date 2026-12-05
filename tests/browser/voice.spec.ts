import { expect, test, type Page } from '@playwright/test';
import { startService } from '../fixtures/service.js';

async function useTestTone(page: Page) {
  await page.addInitScript(() => {
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      if (
        !document.body.dataset.testPlayback &&
        this.buffer?.getChannelData(0).some((sample) => Math.abs(sample) > 0.01)
      ) {
        document.body.dataset.testPlayback = 'active';
        const output = this.context;
        if (output instanceof AudioContext) {
          document.addEventListener('test:suspend-output', () => void output.suspend(), { once: true });
        }
      }
      return start.apply(this, args);
    };
    navigator.mediaDevices.getUserMedia = async () => {
      const audio = new AudioContext();
      await audio.resume();
      const tone = audio.createOscillator();
      const output = audio.createMediaStreamDestination();
      tone.frequency.value = 440;
      tone.connect(output);
      tone.start();
      const track = output.stream.getAudioTracks()[0];
      const stop = track.stop.bind(track);
      track.stop = () => {
        stop();
        tone.stop();
        void audio.close();
        document.body.dataset.testMic = 'closed';
      };
      document.body.dataset.testMic = 'open';
      return output.stream;
    };
  });
}

function receivedAudio(page: Page) {
  let frames = 0;
  page.on('websocket', (socket) => {
    if (new URL(socket.url()).pathname !== '/ws/voice') return;
    socket.on('framereceived', ({ payload }) => {
      if (Buffer.isBuffer(payload) && payload.length === 1280 && payload.some((byte) => byte !== 0)) {
        frames++;
      }
    });
  });
  return () => frames;
}

test('虚构引导岗与负责人轮流对讲，切换到岗位任务仍可收听并释放发言权', async ({
  browser,
  page: manager,
}) => {
  const service = await startService();
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const member = await phone.newPage();
  try {
    await Promise.all([useTestTone(manager), useTestTone(member)]);
    const toMember = receivedAudio(member);
    const toManager = receivedAudio(manager);
    const activity = await service.activity('虚构语音演练', '校园活动');
    const station = await service.station(activity.id, '虚构引导岗');
    await manager.goto(service.origin);
    await manager.getByLabel('用户名').fill(service.username);
    await manager.getByLabel('密码').fill(service.password);
    await manager.getByRole('button', { name: '登录工作台' }).click();
    await manager.getByRole('button', { name: '虚构语音演练' }).click();
    await member.goto(station.url);
    await member.getByLabel('姓名或称呼').fill('虚构引导员');
    await member.getByRole('button', { name: '加入岗位' }).click();
    for (const page of [manager, member]) {
      await page.getByRole('button', { name: '岗位对讲' }).click();
      await page.getByRole('button', { name: '加入收听' }).click();
    }
    const talk = (page: Page) => page.getByRole('button', { name: '开始讲话' });
    await member.getByText('单独呼叫', { exact: true }).click();
    await member.getByLabel('同频道联系人').selectOption({ label: service.username });
    await member.getByRole('button', { name: '发起呼叫' }).click();
    await expect(manager.getByText('虚构引导员 邀请你单独对讲')).toBeVisible();
    await manager.getByRole('button', { name: '接听', exact: true }).click();
    await expect(member.getByText('只有你们两人能收听')).toBeVisible();
    await talk(member).click();
    await expect.poll(toManager).toBeGreaterThan(2);
    await manager.getByRole('button', { name: '结束单独对讲' }).click();
    await expect(member.locator('body')).toHaveAttribute('data-test-mic', 'closed');
    await expect(member.getByText(/频道内\s*2\s*人/)).toBeVisible();
    await talk(manager).click();
    await expect.poll(toMember).toBeGreaterThan(2);
    await expect(member.locator('body')).toHaveAttribute('data-test-playback', 'active');
    await expect(talk(member)).toBeDisabled();
    await manager.getByRole('button', { name: '结束讲话' }).click();
    await expect(manager.locator('body')).toHaveAttribute('data-test-mic', 'closed');
    await talk(member).click();
    await expect.poll(toManager).toBeGreaterThan(2);
    await expect(manager.locator('body')).toHaveAttribute('data-test-playback', 'active');
    await member.getByRole('button', { name: '岗位任务' }).click();
    await expect(member.locator('body')).toHaveAttribute('data-test-mic', 'closed');
    const monitor = member.getByRole('complementary', { name: '岗位对讲收听状态' });
    await expect(monitor).toContainText('虚构引导岗');
    const before = toMember();
    await talk(manager).click();
    await expect.poll(toMember).toBeGreaterThan(before + 2);
    await member.getByRole('button', { name: '确认本人到岗' }).click();
    await expect(member.getByRole('button', { name: '执行记录' })).toHaveCount(0);
    await expect(monitor).toContainText('正在讲话');
    await monitor.getByRole('button', { name: '返回对讲' }).click();
    await expect(talk(member)).toBeDisabled();
    await expect(member.getByText(/频道内\s*2\s*人/)).toBeVisible();
    await member.getByRole('button', { name: '岗位任务' }).click();
    await monitor.getByRole('button', { name: '离开频道' }).click();
    await expect(monitor).toHaveCount(0);
    await expect(manager.locator('body')).toHaveAttribute('data-test-mic', 'closed');
    await expect(manager.getByText(/频道内\s*1\s*人/)).toBeVisible();
    await manager.evaluate(() => document.dispatchEvent(new Event('test:suspend-output')));
    await expect(manager.getByText(/设备音频已中断/)).toBeVisible();
    await manager.getByRole('button', { name: '加入收听' }).click();
    await expect(manager.getByText(/频道内\s*1\s*人/)).toBeVisible();
  } finally {
    await phone.close();
    await manager.close();
    await service.close();
  }
});

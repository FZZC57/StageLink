import { existsSync } from 'node:fs';
import { defineConfig } from '@playwright/test';

const chromeOnWindows = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const executablePath =
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ??
  (process.platform === 'win32' && existsSync(chromeOnWindows) ? chromeOnWindows : undefined);

export default defineConfig({
  testDir: './tests/browser',
  timeout: 40_000,
  retries: 0,
  workers: 1,
  reporter: 'list',
  use: {
    browserName: 'chromium',
    launchOptions: { executablePath },
    trace: 'retain-on-failure',
  },
});

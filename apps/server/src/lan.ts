import { readConfig } from './config.js';
import { lanConfig } from './network.js';
import { startServer } from './start.js';

try {
  const config = lanConfig(readConfig());
  await startServer(config);
  console.info('手机访问：', config.publicBaseUrl);
  console.info('电脑和手机连接同一个 Wi-Fi；请从此地址登录并生成新的岗位二维码。');
} catch (error) {
  console.error(error instanceof Error ? error.message : '局域网服务启动失败');
  process.exitCode = 1;
}

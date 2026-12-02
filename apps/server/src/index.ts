import { createApp } from './app.js';
import { readConfig } from './config.js';

const config = readConfig();
const app = await createApp({ config });
const address = await app.listen({ host: config.host, port: config.port });
console.info('StageLink 正在监听', address);
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void app.close();
  });
}

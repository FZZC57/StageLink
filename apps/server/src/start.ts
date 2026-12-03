import { createApp } from './app.js';
import type { Config } from './config.js';

export async function startServer(config: Config) {
  const app = await createApp({ config });
  try {
    await app.listen({ host: config.host, port: config.port });
  } catch (error) {
    await app.close();
    throw error;
  }
  console.info('StageLink 工作台：', config.publicBaseUrl);
  console.info('监听地址：', config.host + ':' + config.port);
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      void app.close();
    });
  }
  return app;
}

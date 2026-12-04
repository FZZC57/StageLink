import Fastify from 'fastify';
import websocket from '@fastify/websocket';
import cookie from '@fastify/cookie';
import serveStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { readConfig, type Config } from './config.js';
import { Store } from './persistence/store.js';
import { DomainError } from './domain/errors.js';
import { Hub } from './realtime/hub.js';
import { registerHttp, requestSession } from './modules/http.js';

declare module 'fastify' {
  interface FastifyInstance {
    db: Store;
  }
}

export type TlsCredentials = { cert: Buffer; key: Buffer };

export async function createApp(options: {
  config?: Partial<Config>;
  tls?: TlsCredentials;
  now?: () => number;
} = {}) {
  const config = { ...readConfig(), ...options.config };
  const now = options.now ?? Date.now;
  const app = Fastify({ bodyLimit: 8192, ...(options.tls && { https: options.tls }) });
  const db = new Store(config.databasePath);
  app.decorate('db', db);
  app.addHook('onClose', async () => db.close());
  app.setErrorHandler((error, req, reply) => {
    if (error instanceof DomainError)
      return reply.code(error.status).send({ code: error.code, message: error.message });
    const status = (error as { statusCode?: number }).statusCode;
    if (status && status >= 400 && status < 500)
      return reply.code(status).send({ code: 'INVALID_INPUT', message: '请求格式不正确' });
    req.log.error({ err: error }, 'Request failed');
    return reply.code(500).send({ code: 'INTERNAL_ERROR', message: '服务器暂时无法处理请求' });
  });
  try {
    await app.register(cookie);
    await app.register(websocket, { options: { maxPayload: 8192 } });
    const hub = new Hub(db, config, now);
    registerHttp(app, hub, config, now);
    hub.install(app, (req) => requestSession(db, req, now()));
    if (existsSync(join(config.webRoot, 'index.html'))) {
      await app.register(serveStatic, { root: config.webRoot });
      app.setNotFoundHandler((req, reply) => {
        if (
          req.method === 'GET' &&
          !req.url.startsWith('/api/') &&
          req.headers.accept?.includes('text/html')
        ) {
          return reply.sendFile('index.html');
        }
        return reply.code(404).send({ code: 'NOT_FOUND', message: '找不到页面或接口' });
      });
    }
    return app;
  } catch (error) {
    await app.close();
    throw error;
  }
}

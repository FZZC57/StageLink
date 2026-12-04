import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAX_REGISTRATION_CODE_LENGTH } from '@stagelink/contracts';

export const root = fileURLToPath(new URL('../../../', import.meta.url));

function integer(name: string, fallback: number, min: number, max: number) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error('配置无效 ' + name);
  return value;
}

export function readConfig() {
  const envFile = resolve(root, '.env');
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  const port = integer('PORT', 3000, 1, 65535);
  const platformDomain = process.env.RAILWAY_PUBLIC_DOMAIN;
  const publicUrl = new URL(
    process.env.PUBLIC_BASE_URL || (platformDomain ? 'https://' + platformDomain : 'http://localhost:' + port),
  );
  const secure = process.env.NODE_ENV === 'production';
  if (!['http:', 'https:'].includes(publicUrl.protocol) || publicUrl.origin + '/' !== publicUrl.href) {
    throw new Error('PUBLIC_BASE_URL 应是网页对外使用的完整来源地址');
  }
  if (secure && publicUrl.protocol !== 'https:')
    throw new Error('生产环境需要 HTTPS 的 PUBLIC_BASE_URL');
  const origins = (process.env.ALLOWED_ORIGINS || publicUrl.origin).split(',').map((v) => v.trim());
  if (origins.some((o) => new URL(o).origin !== o || (secure && !o.startsWith('https://')))) {
    throw new Error('ALLOWED_ORIGINS 包含无效来源');
  }
  const managerRegistrationCode = process.env.MANAGER_REGISTRATION_CODE || undefined;
  if (
    managerRegistrationCode &&
    (!managerRegistrationCode.trim() || managerRegistrationCode.length > MAX_REGISTRATION_CODE_LENGTH)
  ) {
    throw new Error('MANAGER_REGISTRATION_CODE 需要有效的注册码');
  }
  return {
    ...(managerRegistrationCode && { managerRegistrationCode }),
    host: process.env.HOST || '127.0.0.1',
    port,
    publicBaseUrl: publicUrl.origin,
    allowedOrigins: [...new Set([publicUrl.origin, ...origins])],
    secure,
    databasePath: resolve(root, process.env.DATABASE_PATH || 'data/stagelink.sqlite'),
    syncIntervalMs: integer('SYNC_INTERVAL_MS', 30000, 100, 3600000),
    heartbeatMs: integer('HEARTBEAT_INTERVAL_MS', 15000, 100, 300000),
    heartbeatTimeoutMs: integer('HEARTBEAT_TIMEOUT_MS', 45000, 100, 900000),
    sessionTtlMs: integer('SESSION_TTL_HOURS', 12, 1, 168) * 3600000,
    inviteTtlMs: integer('INVITE_TTL_MINUTES', 30, 1, 1440) * 60000,
    webRoot: resolve(root, 'apps/web/dist'),
  };
}
export type Config = ReturnType<typeof readConfig>;

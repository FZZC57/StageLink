import { closeSync, openSync } from 'node:fs';
import { resolve } from 'node:path';
import Database from 'better-sqlite3';
import { readConfig } from './config.js';

async function backup(destination: string) {
  const source = new Database(readConfig().databasePath, { readonly: true, fileMustExist: true });
  try {
    // Reserve the name before SQLite opens it. Existing backups must never be overwritten.
    closeSync(openSync(destination, 'wx', 0o600));
    await source.backup(destination);
  } finally {
    source.close();
  }
  const copy = new Database(destination, { readonly: true, fileMustExist: true });
  try {
    const violations = copy.prepare('PRAGMA foreign_key_check').all();
    if (copy.pragma('integrity_check', { simple: true }) !== 'ok' || violations.length) {
      throw new Error('备份校验失败');
    }
  } finally {
    copy.close();
  }
}

if (!process.argv[2]) {
  console.error('请指定一个尚不存在的备份文件，例如 npm run db:backup -- ./activity-backup.sqlite');
  process.exitCode = 1;
} else {
  try {
    await backup(resolve(process.argv[2]));
    console.info('SQLite 备份写入并通过完整性校验', resolve(process.argv[2]));
  } catch (error) {
    console.error(error instanceof Error ? error.message : '备份失败');
    process.exitCode = 1;
  }
}

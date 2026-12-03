import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { migrations } from './schema.js';

type Value = string | number | null;

export class Store {
  readonly connection: Database.Database;

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.connection = new Database(path);
    this.connection.pragma('foreign_keys = ON');
    this.connection.pragma('journal_mode = WAL');
    try {
      this.write(() => {
        const version = this.connection.pragma('user_version', { simple: true }) as number;
        if (version > migrations.length) throw new Error('数据库版本高于当前程序');
        for (let index = version; index < migrations.length; index++) {
          // 两个已使用的 v2 分别加入了人员邀请和受阻回执，升级到 v3 时补上另一项。
          const staffVersion =
            index === 2 &&
            this.one("SELECT 1 FROM sqlite_master WHERE type='table' AND name='station_members'");
          this.connection.exec(migrations[staffVersion ? 1 : index]);
          this.connection.pragma('user_version = ' + (index + 1));
        }
      });
    } catch (error) {
      this.connection.close();
      throw error;
    }
  }

  one<T>(sql: string, ...params: Value[]): T | undefined {
    return this.connection.prepare(sql).get(...params) as T | undefined;
  }
  all<T>(sql: string, ...params: Value[]): T[] {
    return this.connection.prepare(sql).all(...params) as T[];
  }
  run(sql: string, ...params: Value[]) {
    return this.connection.prepare(sql).run(...params);
  }
  write<T>(work: () => T): T {
    return this.connection.transaction(work).immediate();
  }
  read<T>(work: () => T): T {
    return this.connection.transaction(work)();
  }
  close() {
    this.connection.close();
  }
}

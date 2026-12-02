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
    const version = this.connection.pragma('user_version', { simple: true }) as number;
    if (version > migrations.length) {
      this.connection.close();
      throw new Error('数据库版本高于当前程序');
    }
    migrations.slice(version).forEach((sql, i) => {
      this.write(() => {
        this.connection.exec(sql);
        this.connection.pragma('user_version = ' + (version + i + 1));
      });
    });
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

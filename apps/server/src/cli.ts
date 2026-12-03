import { readConfig } from './config.js';
import { Store } from './persistence/store.js';
import { initializeOwner } from './modules/auth.js';
import { createActivity, createStation } from './modules/activities.js';
import type { Session } from '@stagelink/contracts';

function seed(db: Store, username?: string) {
  db.write(() => {
    if (db.one("SELECT name FROM seeds WHERE name='campus-v1'")) {
      console.info('示例已载入');
      return;
    }
    const users = username
      ? db.all<{ id: string; username: string }>(
          'SELECT id,username FROM users WHERE username=?',
          username,
        )
      : db.all<{ id: string; username: string }>('SELECT id,username FROM users LIMIT 2');
    if (users.length > 1)
      throw new Error('数据库中有多个负责人，请用 ADMIN_USERNAME 指定示例活动的归属');
    const [user] = users;
    if (!user)
      throw new Error(
        username ? 'ADMIN_USERNAME 指定的负责人不存在' : '请先注册负责人或运行 npm run db:init',
      );
    const owner: Session = { role: 'manager', actorId: user.id, stationId: null, activityId: null };
    const examples = [
      { name: '校园讲座', kind: '讲座', location: '报告厅', stations: ['入口签到', '会场协调'] },
      { name: '迎新活动', kind: '迎新', location: '学生活动中心', stations: ['报到引导', '物资领取'] },
    ];
    for (const example of examples) {
      const activity = createActivity(
        db,
        owner,
        {
          name: example.name,
          kind: example.kind,
          location: example.location,
          startsAt: null,
          description: '虚构活动，供课程演示使用',
        },
        Date.now(),
      );
      for (const name of example.stations) createStation(db, owner, activity.id, name, '', Date.now());
    }
    db.run("INSERT INTO seeds VALUES('campus-v1')");
    console.info('已为负责人「' + user.username + '」载入校园讲座、迎新活动及各自岗位');
  });
}

const db = new Store(readConfig().databasePath);
try {
  switch (process.argv[2]) {
    case 'migrate':
      console.info('数据库迁移已完成');
      break;
    case 'init-owner':
      await initializeOwner(db, process.env.ADMIN_USERNAME ?? '', process.env.ADMIN_PASSWORD ?? '');
      console.info('负责人账户已初始化');
      break;
    case 'seed':
      seed(db, process.env.ADMIN_USERNAME?.trim());
      break;
    default:
      throw new Error('请选择 migrate、init-owner 或 seed');
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : '操作未完成');
  process.exitCode = 1;
} finally {
  db.close();
}

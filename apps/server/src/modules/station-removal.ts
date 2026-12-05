import type { Session } from '@stagelink/contracts';
import { expirePending } from '../domain/commands.js';
import { forbidden } from '../domain/errors.js';
import type { Store } from '../persistence/store.js';
import { recordEvent, requireActivity, requireManager } from './activities.js';

export function removeStation(
  db: Store,
  owner: Session,
  activityId: string,
  stationId: string,
  now: number,
) {
  requireManager(owner);
  return db.write(() => {
    requireActivity(db, owner, activityId);
    const station = db.one<{ name: string; removed_at: number | null }>(
      'SELECT name,removed_at FROM stations WHERE activity_id=? AND id=?',
      activityId,
      stationId,
    );
    if (!station) throw forbidden();
    if (station.removed_at !== null) return [];
    // 归档冻结该岗位的进度，先结算截至删除时刻已逾期的目标。
    const events = expirePending(db, now, activityId, { stationId });
    db.run('UPDATE stations SET removed_at=? WHERE id=?', now, stationId);
    db.run('DELETE FROM invites WHERE station_id=?', stationId);
    db.run('DELETE FROM sessions WHERE station_id=?', stationId);
    events.push(
      recordEvent(db, activityId, stationId, 'station.removed', '删除岗位「' + station.name + '」', now),
    );
    return events;
  });
}

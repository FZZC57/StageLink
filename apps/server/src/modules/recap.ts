import type { Store } from '../persistence/store.js';

function cell(value: string | number | null) {
  let text = String(value ?? '');
  // 岗位、姓名和指令均可自由输入。表格打开 CSV 时应将这些前缀视为文本。
  if (/^\s*[=+@＝＋－＠-]|^[\t\r\n]/u.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}

export function recapCsv(db: Store, activityId: string) {
  const rows = db.all<Record<string, string | number | null>>(
    `WITH activity_stations AS (
    SELECT id,activity_id,name,removed_at,rowid AS station_order FROM stations WHERE activity_id=?
  ), attendance AS (
    SELECT station_id, count(*) AS invited, count(arrived_at) AS arrived
    FROM station_members WHERE station_id IN (SELECT id FROM activity_stations)
      AND replaced_at IS NULL AND retired_at IS NULL
    GROUP BY station_id
  )
  SELECT s.name AS station, CASE WHEN s.removed_at IS NULL THEN '在用' ELSE '已删除' END AS station_status,
    coalesce(a.invited,0) AS invited,coalesce(a.arrived,0) AS arrived,c.id AS command_id,c.content AS command,
    CASE WHEN x.command_id IS NOT NULL THEN '已取消' WHEN t.status='PENDING' THEN '待确认'
      WHEN t.status='ACKNOWLEDGED' THEN '已确认' WHEN t.status='COMPLETED' THEN '已完成'
      WHEN t.status='BLOCKED' THEN '执行受阻' WHEN t.status='EXPIRED' THEN '已过期' END AS state,
    strftime('%Y-%m-%dT%H:%M:%fZ',t.acknowledged_at/1000.0,'unixepoch') AS acknowledged,
    strftime('%Y-%m-%dT%H:%M:%fZ',t.completed_at/1000.0,'unixepoch') AS completed,
    m.name AS member,CASE WHEN m.retired_at IS NOT NULL THEN '已移出'
      WHEN m.replaced_at IS NOT NULL THEN '已换下' END AS former,
    strftime('%Y-%m-%dT%H:%M:%fZ',r.acknowledged_at/1000.0,'unixepoch') AS receipt,
    difficulties.notes,rev.reason,rev.replacement_id,s.id AS station_id
  FROM activity_stations s LEFT JOIN attendance a ON a.station_id=s.id
  LEFT JOIN command_targets t ON t.activity_id=s.activity_id AND t.station_id=s.id
  LEFT JOIN commands c ON c.id=t.command_id
  LEFT JOIN cancelled_targets x ON x.command_id=c.id AND x.station_id=s.id
  LEFT JOIN command_revisions rev ON rev.command_id=x.command_id
  LEFT JOIN command_member_receipts r ON r.command_id=c.id AND r.station_id=s.id
  LEFT JOIN station_members m ON m.id=r.member_id
  LEFT JOIN (SELECT station_id,json_extract(payload,'$.commandId') AS cid,
    group_concat(json_extract(payload,'$.summary'),char(10) ORDER BY seq) AS notes
    FROM events WHERE activity_id=? AND type='command.issueReported' GROUP BY station_id,cid) difficulties
    ON difficulties.station_id=s.id AND difficulties.cid=c.id
  ORDER BY s.station_order,c.rowid,m.rowid`,
    activityId,
    activityId,
  );
  const header = [
    '岗位',
    '岗位状态',
    '应到',
    '实到',
    '指令编号',
    '指令',
    '进度',
    '首次确认时间 UTC',
    '完成时间 UTC',
    '收件人',
    '成员备注',
    '个人确认时间 UTC',
    '困难记录',
    '取消原因',
    '替代指令编号',
    '岗位编号',
  ];
  return (
    '\uFEFF' +
    [header, ...rows.map((row) => Object.values(row))]
      .map((row) => row.map(cell).join(','))
      .join('\r\n') +
    '\r\n'
  );
}

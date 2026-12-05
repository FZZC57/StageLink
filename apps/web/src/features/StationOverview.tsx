import { useId, useState } from 'react';
import type { Snapshot, StaffMember, Station } from '@stagelink/contracts';
import { attendanceLabel, issueReporterLabel, readinessLabel } from '../components/format';
import { TaskList } from './TaskList';

function StationRow({ station, snapshot, live }: { station: Station; snapshot: Snapshot; live: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const detailId = useId();
  const attendance = snapshot.attendance.find((item) => item.stationId === station.id);
  const members = expanded ? snapshot.staff.filter((member) => member.stationId === station.id) : [];
  const tasks = expanded ? snapshot.tasks.filter((task) => task.stationId === station.id) : [];
  const connectionLabel = !live ? '岗位连接情况待同步'
    : snapshot.online.includes(station.id) ? '有岗位终端连接' : '当前无岗位终端连接';
  return (
    <article className="station-row" data-station-id={station.id}>
      <h3>
        <button
          className="station-toggle"
          aria-label={'查看' + station.name + '详情'}
          aria-describedby={detailId + '-attendance'}
          aria-expanded={expanded}
          aria-controls={detailId}
          onClick={() => setExpanded(!expanded)}
        >
          <span className="station-title">
            {station.name}
            {station.readiness === 'ISSUE' && <span className="pill ISSUE">有问题</span>}
          </span>
          <span id={detailId + '-attendance'} className="station-attendance">
            到岗 {attendance?.arrivedCount ?? 0} / {attendance?.invitedCount ?? 0} 人
          </span>
        </button>
      </h3>
      <div id={detailId} hidden={!expanded} className="station-detail">
        {expanded && (
          <>
            {station.description && <p className="muted">{station.description}</p>}
            <p className="muted">
              {connectionLabel} · 岗位准备状态：{readinessLabel[station.readiness]}
            </p>
            {station.readiness === 'ISSUE' && (
              <p className="task-issue">
                岗位问题 · {station.note || '待处理'} · {issueReporterLabel(station)}
              </p>
            )}
            <details className="station-fold">
              <summary>到岗名单 <small>{members.length} 人</small></summary>
              <MemberList members={members} />
            </details>
            <details className="station-fold" open>
              <summary>指令与回执 <small>{tasks.length} 条</small></summary>
              <TaskList tasks={tasks} members={members} embedded />
            </details>
          </>
        )}
      </div>
    </article>
  );
}

function MemberList({ members }: { members: StaffMember[] }) {
  if (members.length === 0) return <p className="muted">尚未邀请成员。</p>;
  return (
    <ul className="attendance-members" aria-label="到岗名单">
      {members.map((member) => (
        <li key={member.id} data-member-id={member.id}>
          <span>{member.name || '待加入人员'}</span>
          <span className={'pill ' + (member.arrivedAt !== null ? 'COMPLETED' : 'PENDING')}>
            {attendanceLabel(member)}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function StationOverview({
  snapshot,
  live,
  onAddStation,
}: {
  snapshot: Snapshot;
  live: boolean;
  onAddStation: () => void;
}) {
  let arrived = 0;
  let expected = 0;
  for (const station of snapshot.attendance) {
    arrived += station.arrivedCount;
    expected += station.invitedCount;
  }
  return (
    <section className="panel station-overview">
      <div className="panel-heading">
        <h2>岗位到岗情况</h2>
      </div>
      {snapshot.stations.length === 0 ? (
        <>
          <p className="empty">还没有岗位。</p>
          <button className="secondary" onClick={onAddStation}>
            添加第一个岗位
          </button>
        </>
      ) : (
        <>
          <div className="staff-attendance" role="group" aria-label="工作人员到岗">
            <span>工作人员到岗</span>
            <strong>已到 {arrived} / 应到 {expected} 人</strong>
          </div>
          <div className="station-list">
            {snapshot.stations.map((station) => (
              <StationRow key={station.id} station={station} snapshot={snapshot} live={live} />
            ))}
          </div>
        </>
      )}
    </section>
  );
}

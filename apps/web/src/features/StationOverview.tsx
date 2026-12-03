import { useId, useState } from 'react';
import type { Snapshot, StaffMember, Station } from '@stagelink/contracts';
import { attendanceLabel } from '../components/format';
import { TaskList } from './TaskList';

function StationRow({ station, snapshot }: { station: Station; snapshot: Snapshot }) {
  const [expanded, setExpanded] = useState(false);
  const detailId = useId();
  const attendance = snapshot.attendance.find((item) => item.stationId === station.id);
  const members = expanded ? snapshot.staff.filter((member) => member.stationId === station.id) : [];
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
            {station.readiness === 'ISSUE' && (
              <p className="task-issue">岗位问题 · {station.note || '待处理'}</p>
            )}
            <h3>到岗名单</h3>
            <MemberList members={members} />
            <TaskList
              tasks={snapshot.tasks.filter((task) => task.stationId === station.id)}
              members={members}
            />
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
  onAddStation,
}: {
  snapshot: Snapshot;
  onAddStation: () => void;
}) {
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
        <div className="station-list">
          {snapshot.stations.map((station) => (
            <StationRow key={station.id} station={station} snapshot={snapshot} />
          ))}
        </div>
      )}
    </section>
  );
}

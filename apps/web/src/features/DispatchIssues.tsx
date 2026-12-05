import type { Station, Task } from '@stagelink/contracts';
import { issueReporterLabel } from '../components/format';

export function DispatchIssues({
  stations,
  tasks,
  selectedStationIds,
}: {
  stations: Station[];
  tasks: Task[];
  selectedStationIds: string[];
}) {
  const selected = new Set(selectedStationIds);
  const stationNames = new Map(stations.map((station) => [station.id, station.name]));
  const issues = stations.filter((station) => selected.has(station.id) && station.readiness === 'ISSUE');
  const blocked = tasks.filter((task) => selected.has(task.stationId) && task.state === 'BLOCKED');
  if (!issues.length && !blocked.length) return null;
  return (
    <aside className="dispatch-issues" aria-label="所选岗位待处理情况">
      <strong>所选岗位待处理情况</strong>
      <ul>
        {issues.map((station) => (
          <li key={station.id}>
            {station.name} · 岗位问题 · {station.note || '未填写说明'}
            <small>{issueReporterLabel(station)}</small>
          </li>
        ))}
        {blocked.map((task) => (
          <li key={task.id + '/' + task.stationId}>
            {stationNames.get(task.stationId)} · 指令「{task.text}」执行受阻 · {task.issueNote}
            <small>{issueReporterLabel(task)}</small>
          </li>
        ))}
      </ul>
    </aside>
  );
}

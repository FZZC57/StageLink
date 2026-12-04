import { useState } from 'react';
import type { BusinessEvent, Snapshot } from '@stagelink/contracts';
import { api, errorMessage } from '../api';
import { dateTime } from '../components/format';
import { FormFeedback } from '../components/FormFeedback';
import { TaskList } from './TaskList';

export function Records({ snapshot }: { snapshot: Snapshot }) {
  const [pages, setPages] = useState<BusinessEvent[][]>([]);
  const [stationId, setStationId] = useState('');
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const current = pages.at(-1) ?? snapshot.events;
  const archived = snapshot.archivedStations ?? [];
  const stationNames = new Map(snapshot.stations.map((s) => [s.id, s.name]));
  for (const station of archived) stationNames.set(station.id, station.name + '（已删除）');
  const showArchivedTasks = archived.some((station) => station.id === stationId);
  const rows = current.filter(
    (event) =>
      (!stationId || event.payload.stationId === stationId) &&
      event.payload.summary.includes(query.trim()),
  );
  async function earlier() {
    const before = current.at(-1)?.seq;
    if (!before) return;
    setBusy(true);
    setError('');
    try {
      const page = await api<BusinessEvent[]>(
        '/activities/' + snapshot.activity.id + '/records?beforeSeq=' + before,
      );
      setPages([...pages, page]);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel">
      <div className="panel-heading">
        <h2>执行记录</h2>
        <a
          className="secondary"
          download
          href={'/api/activities/' + snapshot.activity.id + '/recap.csv?role=manager'}
        >
          导出活动复盘 CSV
        </a>
        <span className="count">{pages.length === 0 ? '最新记录' : '历史记录'}</span>
      </div>
      <div className="record-tools">
        <label>
          本页关键词
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="查找执行记录"
          />
        </label>
        <label>
          筛选岗位
          <select value={stationId} onChange={(e) => setStationId(e.target.value)}>
            <option value="">全部岗位</option>
            {Array.from(stationNames, ([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
      </div>
      {showArchivedTasks && (
        <TaskList
          key={stationId}
          tasks={snapshot.tasks.filter((task) => task.stationId === stationId)}
          members={[]}
        />
      )}
      <ol className="records">
        {rows.map((event) => (
          <li key={event.eventId}>
            <time>{dateTime(event.serverTime)}</time>
            <div>
              {event.payload.summary}
              <small>
                {event.payload.stationId ? stationNames.get(event.payload.stationId) : '活动工作台'}
              </small>
            </div>
          </li>
        ))}
      </ol>
      {rows.length === 0 && <p className="empty">本页没有匹配记录。</p>}
      <div className="button-row">
        {pages.length > 0 && (
          <button className="secondary" disabled={busy} onClick={() => setPages(pages.slice(0, -1))}>
            较新一页
          </button>
        )}
        {current.length === 100 && (
          <button className="secondary" disabled={busy} onClick={earlier}>
            {busy ? '读取中…' : '更早记录'}
          </button>
        )}
      </div>
      <FormFeedback error message={error} />
    </section>
  );
}

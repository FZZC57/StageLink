import { useState } from 'react';
import type { BusinessEvent, Session, Snapshot } from '@stagelink/contracts';
import { api, errorMessage } from '../api';
import { dateTime } from '../components/format';
import { FormFeedback } from '../components/FormFeedback';

export function Records({ snapshot, role }: { snapshot: Snapshot; role: Session['role'] }) {
  const [pages, setPages] = useState<BusinessEvent[][]>([]);
  const [stationId, setStationId] = useState('');
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const current = pages.at(-1) ?? snapshot.events;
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
        undefined,
        role,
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
            {snapshot.stations.map((station) => (
              <option key={station.id} value={station.id}>
                {station.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <ol className="records">
        {rows.map((event) => (
          <li key={event.eventId}>
            <time>{dateTime(event.serverTime)}</time>
            <div>
              {event.payload.summary}
              <small>
                {snapshot.stations.find((station) => station.id === event.payload.stationId)?.name ??
                  '活动工作台'}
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

import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { Snapshot, Station, Task } from '@stagelink/contracts';
import type { RoomConnection } from '../realtime/connection';
import { dateTime, readinessLabel, taskLabel } from '../components/format';

type SendAction = RoomConnection['send'];

export function Publish({
  stations,
  publishedId,
  blocked,
  send,
}: {
  stations: Station[];
  publishedId: string | null;
  blocked: boolean;
  send: SendAction;
}) {
  const submittedId = useRef<string | undefined>(undefined);
  const [text, setText] = useState('');
  const [deadline, setDeadline] = useState('');
  useEffect(() => {
    if (publishedId && publishedId === submittedId.current) {
      setText('');
      setDeadline('');
      submittedId.current = undefined;
    }
  }, [publishedId]);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    submittedId.current = send({
      type: 'publish',
      payload: {
        text,
        stationId: String(data.get('stationId')),
        ackDeadline: deadline ? new Date(deadline).getTime() : null,
      },
    });
  }
  return (
    <section className="panel publish">
      <div className="panel-heading">
        <h2>发布指令</h2>
      </div>
      {stations.length === 0 ? (
        <p className="empty">请先在「岗位与邀请」中添加岗位。</p>
      ) : (
        <form onSubmit={submit}>
          <label>
            目标岗位
            <select required name="stationId">
              {stations.map((station) => (
                <option key={station.id} value={station.id}>
                  {station.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            指令内容
            <textarea
              name="text"
              rows={3}
              required
              value={text}
              disabled={blocked}
              onChange={(event) => setText(event.target.value)}
              maxLength={1000}
              placeholder="写明需要该岗位完成的现场任务"
            />
          </label>
          <label>
            接单截止时间 <small>可选</small>
            <input
              type="datetime-local"
              name="deadline"
              value={deadline}
              disabled={blocked}
              onChange={(event) => setDeadline(event.target.value)}
            />
          </label>
          <button className="primary wide" disabled={blocked}>
            发布指令
          </button>
        </form>
      )}
    </section>
  );
}

export function ReadinessForm({
  station,
  blocked,
  send,
}: {
  station: Station;
  blocked: boolean;
  send: SendAction;
}) {
  const [choice, setChoice] = useState(station.readiness);
  const [note, setNote] = useState(station.note);
  return (
    <section className="panel">
      <div className="panel-heading">
        <h2>岗位准备状态</h2>
        <span className={'pill ' + station.readiness}>{readinessLabel[station.readiness]}</span>
      </div>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          send({ type: 'ready', payload: { readiness: choice, note: choice === 'ISSUE' ? note : '' } });
        }}
      >
        <label>
          上报状态
          <select value={choice} onChange={(e) => setChoice(e.target.value as Station['readiness'])}>
            {Object.entries(readinessLabel).map(([key, value]) => (
              <option key={key} value={key}>
                {value}
              </option>
            ))}
          </select>
        </label>
        {choice === 'ISSUE' && (
          <label>
            问题说明 <small>可选</small>
            <textarea rows={2} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
        )}
        <button disabled={blocked} className="secondary">
          提交准备状态
        </button>
      </form>
    </section>
  );
}

export function TaskList({
  snapshot,
  stationMode,
  blocked,
  send,
}: {
  snapshot: Snapshot;
  stationMode: boolean;
  blocked: boolean;
  send: SendAction;
}) {
  const [filter, setFilter] = useState('all');
  const rows = snapshot.tasks.filter((task) => filter === 'all' || task.state === filter);
  return (
    <section className="panel">
      <div className="panel-heading">
        <h2>{stationMode ? '我的指令' : '指令进展'}</h2>
        <select
          className="compact"
          aria-label="指令状态筛选"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        >
          <option value="all">全部状态</option>
          {Object.entries(taskLabel).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
      </div>
      {rows.length === 0 ? (
        <p className="empty">暂无{filter === 'all' ? '' : taskLabel[filter as Task['state']]}指令</p>
      ) : (
        <div className="task-list">
          {rows.map((task) => (
            <article key={task.id + task.stationId} className="task">
              <div className="task-meta">
                <span className={'pill ' + task.state}>{taskLabel[task.state]}</span>
                <span>{snapshot.stations.find((s) => s.id === task.stationId)?.name}</span>
                <time>{dateTime(task.createdAt)}</time>
              </div>
              <h3>{task.text}</h3>
              {task.ackDeadline !== null && <small>接单截止 {dateTime(task.ackDeadline)}</small>}
              {task.acknowledgedAt !== null && <small>人工确认 {dateTime(task.acknowledgedAt)}</small>}
              {task.completedAt !== null && <small>报告完成 {dateTime(task.completedAt)}</small>}
              {stationMode && task.state === 'PENDING' && (
                <button
                  className="primary"
                  disabled={blocked}
                  onClick={() => send({ type: 'ack', payload: { commandId: task.id } })}
                >
                  确认收到
                </button>
              )}
              {stationMode && task.state === 'ACKNOWLEDGED' && (
                <button
                  className="primary"
                  disabled={blocked}
                  onClick={() => send({ type: 'complete', payload: { commandId: task.id } })}
                >
                  报告完成
                </button>
              )}
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

export function StationsStatus({ snapshot }: { snapshot: Snapshot }) {
  return (
    <section className="panel">
      <div className="panel-heading">
        <h2>岗位状态</h2>
        <span className="count">{snapshot.stations.length} 个岗位</span>
      </div>
      {snapshot.stations.length === 0 && <p className="empty">还没有岗位。</p>}
      <div className="station-list">
        {snapshot.stations.map((station) => (
          <article className="station-row" key={station.id}>
            <div>
              <h3>{station.name}</h3>
              <small>{snapshot.online.includes(station.id) ? '终端在线' : '终端离线'}</small>
            </div>
            <span className={'pill ' + station.readiness}>{readinessLabel[station.readiness]}</span>
            {station.note && <p>{station.note}</p>}
          </article>
        ))}
      </div>
    </section>
  );
}

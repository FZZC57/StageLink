import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { Snapshot, StaffMember, Station, Task } from '@stagelink/contracts';
import { MAX_COMMAND_TARGETS } from '@stagelink/contracts';
import type { RoomConnection } from '../realtime/connection';
import { dateTime, taskLabel } from '../components/format';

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
  const [stationIds, setStationIds] = useState(() => stations.slice(0, 1).map((station) => station.id));
  useEffect(() => {
    if (publishedId && publishedId === submittedId.current) {
      setText('');
      setDeadline('');
      submittedId.current = undefined;
    }
  }, [publishedId]);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (stationIds.length === 0) return;
    submittedId.current = send({
      type: 'publish',
      payload: {
        text,
        ...(stationIds.length === 1 ? { stationId: stationIds[0] } : { stationIds }),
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
          <fieldset className="target-stations" disabled={blocked}>
            <legend>目标岗位（可多选）</legend>
            <div className="target-choices">
              {stations.map((station) => (
                <label key={station.id}>
                  <input
                    type="checkbox"
                    name="stationIds"
                    value={station.id}
                    checked={stationIds.includes(station.id)}
                    disabled={
                      !stationIds.includes(station.id) && stationIds.length >= MAX_COMMAND_TARGETS
                    }
                    onChange={(event) =>
                      setStationIds((selected) =>
                        event.target.checked
                          ? [...selected, station.id]
                          : selected.filter((id) => id !== station.id),
                      )
                    }
                  />
                  <span>{station.name}</span>
                </label>
              ))}
            </div>
            <small>
              已选 {stationIds.length} 个岗位，请选择 1–{MAX_COMMAND_TARGETS} 个；各岗位独立确认和完成。
            </small>
          </fieldset>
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
              placeholder="写明需要所选岗位完成的现场任务"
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
          <button className="primary wide" disabled={blocked || stationIds.length === 0}>
            发布指令
          </button>
        </form>
      )}
    </section>
  );
}

export function AttendanceForm({
  member,
  blocked,
  send,
}: {
  member: StaffMember;
  blocked: boolean;
  send: SendAction;
}) {
  return (
    <section className="panel personal-attendance">
      <div className="panel-heading">
        <h2>我的到岗</h2>
        <span className={'pill ' + (member.arrivedAt !== null ? 'COMPLETED' : 'PENDING')}>
          {member.arrivedAt !== null ? '已到岗' : '待到岗'}
        </span>
      </div>
      <p>
        工作人员：<strong>{member.name}</strong>
      </p>
      {member.arrivedAt !== null ? (
        <p className="muted">到岗时间 {dateTime(member.arrivedAt)}</p>
      ) : (
        <button
          className="primary"
          disabled={blocked}
          onClick={() => send({ type: 'arrive', payload: {} })}
        >
          确认到岗
        </button>
      )}
      <p className="muted">请本人到场后确认。网络中断不会清除已保存的到岗记录。</p>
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
            <article
              key={JSON.stringify([task.id, task.stationId])}
              className="task"
              data-command-id={task.id}
              data-station-id={task.stationId}
            >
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
        {snapshot.stations.map((station) => {
          const attendance = snapshot.attendance.find((item) => item.stationId === station.id);
          const members = snapshot.staff.filter((member) => member.stationId === station.id);
          return (
            <article className="station-row" key={station.id} data-station-id={station.id}>
              <div>
                <h3>{station.name}</h3>
                <small>{snapshot.online.includes(station.id) ? '岗位在线' : '岗位离线'}</small>
              </div>
              <span className="count">
                到岗 {attendance?.arrivedCount ?? 0} / {attendance?.invitedCount ?? 0} 人
              </span>
              {members.length === 0 ? (
                <p className="muted">尚未邀请工作人员</p>
              ) : (
                <ul className="attendance-members">
                  {members.map((member) => (
                    <li key={member.id} data-member-id={member.id}>
                      <span>{member.name || '待加入人员'}</span>
                      <span className={'pill ' + (member.arrivedAt !== null ? 'COMPLETED' : 'PENDING')}>
                        {member.arrivedAt !== null ? '已到岗' : '待到岗'}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
}

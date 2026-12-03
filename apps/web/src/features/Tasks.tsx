import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { Snapshot, StaffMember, Station, Task } from '@stagelink/contracts';
import { MAX_COMMAND_TARGETS } from '@stagelink/contracts';
import type { RoomConnection } from '../realtime/connection';
import { attendanceLabel, dateTime, readinessLabel, taskLabel } from '../components/format';
import { DateTimeFields, type DateTimeValue } from '../components/DateTimeFields';
import { FormFeedback } from '../components/FormFeedback';

type SendAction = RoomConnection['send'];
const deadlineFormat = new Intl.DateTimeFormat('zh-CN', {
  dateStyle: 'long',
  timeStyle: 'medium',
  hourCycle: 'h23',
});

function localFields(timestamp: number): DateTimeValue {
  const d = new Date(timestamp);
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    date: `${String(d.getFullYear()).padStart(4, '0')}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    time: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
  };
}

export function Publish({
  stations,
  publishedId,
  getServerTime,
  deadlineFeedback,
  clearDeadlineFeedback,
  blocked,
  send,
  onAddStation,
}: {
  stations: Station[];
  publishedId: string | null;
  getServerTime: RoomConnection['getServerTime'];
  deadlineFeedback: string;
  clearDeadlineFeedback: () => void;
  blocked: boolean;
  send: SendAction;
  onAddStation: () => void;
}) {
  const submittedId = useRef<string | undefined>(undefined);
  const [text, setText] = useState('');
  const [deadline, setDeadline] = useState<DateTimeValue>({ date: '', time: '' });
  const [deadlineError, setDeadlineError] = useState('');
  const [multi, setMulti] = useState(false);
  const [stationIds, setStationIds] = useState<string[]>([]);
  useEffect(() => {
    if (publishedId && publishedId === submittedId.current) {
      setText('');
      setDeadline({ date: '', time: '' });
      setDeadlineError('');
      submittedId.current = undefined;
    }
  }, [publishedId]);
  function changeDeadline(next: DateTimeValue) {
    setDeadline(next);
    setDeadlineError('');
    clearDeadlineFeedback();
  }
  function fiveMinutesLater() {
    return localFields((getServerTime() ?? Date.now()) + 5 * 60_000);
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const { date, time } = deadline;
    const ackDeadline = date && time ? new Date(date + 'T' + time).getTime() : null;
    let issue = '';
    let correction = date ? 'deadlineTime' : 'deadlineDate';
    if (Boolean(date) !== Boolean(time)) {
      issue = date ? '请选择接单截止时刻。' : '请选择接单截止日期。';
    } else if (ackDeadline !== null) {
      const now = getServerTime();
      const local = localFields(ackDeadline);
      if (local.date !== date || local.time !== time) {
        issue = '该时刻在当前时区不存在，请重新选择接单截止时间。';
      } else if (now !== null && ackDeadline <= now) {
        issue = `所选截止时间为 ${deadlineFormat.format(ackDeadline)}，当前服务器时间约为 ${deadlineFormat.format(now)}。请选择更晚的时刻。`;
        if (date < localFields(now).date) correction = 'deadlineDate';
      }
    }
    if (issue) {
      setDeadlineError(issue);
      const field = event.currentTarget.elements.namedItem(correction);
      if (field instanceof HTMLButtonElement) field.focus();
      return;
    }
    setDeadlineError('');
    submittedId.current = send({
      type: 'publish',
      payload: {
        ...(multi ? { stationIds } : { stationId: String(data.get('stationId')) }),
        text,
        ackDeadline,
      },
    });
  }
  return (
    <section className="panel publish">
      <div className="panel-heading">
        <h2>发布指令</h2>
      </div>
      {stations.length === 0 ? (
        <button className="secondary create-first-station" onClick={onAddStation}>
          添加第一个岗位
        </button>
      ) : (
        <form onSubmit={submit}>
          {stations.length > 1 && (
            <div className="dispatch-mode" role="group" aria-label="发送范围">
              <button
                type="button"
                aria-pressed={!multi}
                disabled={blocked}
                onClick={() => setMulti(false)}
              >
                单岗位
              </button>
              <button
                type="button"
                aria-pressed={multi}
                disabled={blocked}
                onClick={() => setMulti(true)}
              >
                多岗位
              </button>
            </div>
          )}
          {multi ? (
            <fieldset className="station-picker" disabled={blocked}>
              <legend>目标岗位</legend>
              <div className="selection-summary">
                <span>已选 {stationIds.length} 个岗位</span>
                {stations.length <= MAX_COMMAND_TARGETS && (
                  <button
                    type="button"
                    className="text-button"
                    onClick={() =>
                      setStationIds(
                        stationIds.length === stations.length ? [] : stations.map((s) => s.id),
                      )
                    }
                  >
                    {stationIds.length === stations.length ? '清空选择' : '全选'}
                  </button>
                )}
              </div>
              <div className="recipient-options">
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
                      onChange={(event) => {
                        const checked = event.currentTarget.checked;
                        setStationIds((selected) =>
                          checked
                            ? [...selected, station.id]
                            : selected.filter((id) => id !== station.id),
                        );
                      }}
                    />
                    {station.name}
                  </label>
                ))}
              </div>
              {stations.length > MAX_COMMAND_TARGETS && (
                <small>每次最多选择 {MAX_COMMAND_TARGETS} 个岗位</small>
              )}
            </fieldset>
          ) : (
            <label>
              目标岗位
              <select required name="stationId" disabled={blocked}>
                {stations.map((station) => (
                  <option key={station.id} value={station.id}>
                    {station.name}
                  </option>
                ))}
              </select>
            </label>
          )}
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
          <div className="publish-deadline">
            <DateTimeFields
              legend="接单截止时间"
              labelPrefix="截止"
              fieldPrefix="deadline"
              value={deadline}
              disabled={blocked}
              suggestedTime={fiveMinutesLater().time}
              onChange={changeDeadline}
            />
            <div className="deadline-hint">
              <small>在所选分钟的 00 秒截止。</small>
              <button
                type="button"
                className="text-button"
                disabled={blocked}
                onClick={() => changeDeadline(fiveMinutesLater())}
              >
                5 分钟后
              </button>
            </div>
            <FormFeedback error message={deadlineError || deadlineFeedback} />
          </div>
          <button className="primary wide" disabled={blocked || (multi && !stationIds.length)}>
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
    <section className="panel readiness-form">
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
          <select
            disabled={blocked}
            value={choice}
            onChange={(e) => setChoice(e.target.value as Station['readiness'])}
          >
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
            <textarea
              disabled={blocked}
              rows={2}
              maxLength={300}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </label>
        )}
        <button disabled={blocked} className="secondary">
          提交准备状态
        </button>
      </form>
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
      <div>
        <h2>我的到岗</h2>
        <p className="muted">
          {member.name}
          {member.arrivedAt !== null
            ? ' · ' + dateTime(member.arrivedAt) + ' 到岗'
            : ' · 请在抵达现场后确认'}
        </p>
      </div>
      <div className="attendance-action">
        <span className={'pill ' + (member.arrivedAt !== null ? 'COMPLETED' : 'PENDING')}>
          {attendanceLabel(member)}
        </span>
        {member.arrivedAt === null && (
          <button
            className="primary"
            disabled={blocked}
            onClick={() => send({ type: 'arrive', payload: {} })}
          >
            确认到岗
          </button>
        )}
      </div>
    </section>
  );
}

function ReceiptActions({ task, blocked, send }: { task: Task; blocked: boolean; send: SendAction }) {
  const [reporting, setReporting] = useState(false);
  const [note, setNote] = useState('');
  const payload = { commandId: task.id };
  if (task.state === 'PENDING') {
    return (
      <button className="primary" disabled={blocked} onClick={() => send({ type: 'ack', payload })}>
        确认收到
      </button>
    );
  }
  if (task.state === 'BLOCKED') {
    return (
      <button className="primary" disabled={blocked} onClick={() => send({ type: 'resume', payload })}>
        恢复执行
      </button>
    );
  }
  if (task.state !== 'ACKNOWLEDGED') return null;
  if (reporting) {
    return (
      <form
        className="issue-form"
        onSubmit={(event) => {
          event.preventDefault();
          send({ type: 'reportIssue', payload: { ...payload, note: note.trim() } });
        }}
      >
        <label>
          困难说明
          <textarea
            rows={2}
            maxLength={300}
            required
            autoFocus
            disabled={blocked}
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
        </label>
        <div className="button-row">
          <button className="primary" disabled={blocked || !note.trim()}>
            提交困难
          </button>
          <button
            type="button"
            className="text-button"
            disabled={blocked}
            onClick={() => setReporting(false)}
          >
            取消
          </button>
        </div>
      </form>
    );
  }
  return (
    <div className="button-row">
      <button className="primary" disabled={blocked} onClick={() => send({ type: 'complete', payload })}>
        报告完成
      </button>
      <button className="secondary" disabled={blocked} onClick={() => setReporting(true)}>
        报告困难
      </button>
    </div>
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
  const groups = new Map<string, Task[]>();
  for (const task of snapshot.tasks) {
    const targets = groups.get(task.id);
    if (targets) targets.push(task);
    else groups.set(task.id, [task]);
  }
  const visible = Array.from(groups.values()).filter(
    (targets) => filter === 'all' || targets.some((task) => task.state === filter),
  );
  const stationNames = new Map(snapshot.stations.map((station) => [station.id, station.name]));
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
      {snapshot.attendance.some((station) => station.invitedCount > 1) && (
        <p className="muted">
          {stationMode
            ? '同岗成员共用一份回执。任何一人确认或报告完成，都会更新全岗进度。'
            : '每个目标岗位各有一份回执。同岗多人确认或完成，只计一次。'}
        </p>
      )}
      {visible.length === 0 ? (
        <p className="empty">暂无{filter === 'all' ? '' : taskLabel[filter as Task['state']]}指令</p>
      ) : (
        <div className="task-list">
          {visible.map((targets) => {
            const first = targets[0];
            const receipts =
              filter === 'all' ? targets : targets.filter((task) => task.state === filter);
            return (
              <article key={first.id} className="task" data-command-id={first.id}>
                <div className="task-meta">
                  {targets.length > 1 && (
                    <strong>
                      完成 {targets.filter((task) => task.state === 'COMPLETED').length} /{' '}
                      {targets.length}
                    </strong>
                  )}
                  <time>发布于 {dateTime(first.createdAt)}</time>
                </div>
                <h3>{first.text}</h3>
                {first.ackDeadline !== null && <small>接单截止 {dateTime(first.ackDeadline)}</small>}
                <ul className="task-targets" aria-label="岗位执行进度">
                  {receipts.map((task) => (
                    <li key={task.stationId} data-station-id={task.stationId}>
                      <div className="task-meta">
                        <strong>{stationNames.get(task.stationId)}</strong>
                        <span className={'pill ' + task.state}>{taskLabel[task.state]}</span>
                      </div>
                      {task.acknowledgedAt !== null && (
                        <small>人工确认 {dateTime(task.acknowledgedAt)}</small>
                      )}
                      {task.completedAt !== null && <small>报告完成 {dateTime(task.completedAt)}</small>}
                      {task.state === 'BLOCKED' && <p className="task-issue">{task.issueNote}</p>}
                      {stationMode && (
                        <ReceiptActions key={task.state} task={task} blocked={blocked} send={send} />
                      )}
                    </li>
                  ))}
                </ul>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}

export function StationsStatus({
  snapshot,
  presenceCurrent,
}: {
  snapshot: Snapshot;
  presenceCurrent: boolean;
}) {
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
          const online = snapshot.online.includes(station.id);
          const liveReport = presenceCurrent && online;
          const presenceLabel = !presenceCurrent ? '连接状态待同步' : online ? '终端在线' : '终端离线';
          const reportPrefix = station.readiness === 'NOT_READY' ? '记录状态：' : '上次上报：';
          return (
            <article className="station-row" key={station.id} data-station-id={station.id}>
              <div className="station-identity">
                <h3>{station.name}</h3>
                <small className={'station-presence' + (liveReport ? ' online' : '')}>
                  {presenceLabel}
                </small>
              </div>
              <span className={liveReport ? 'pill ' + station.readiness : 'pill'}>
                {!liveReport && reportPrefix}
                {readinessLabel[station.readiness]}
              </span>
              {station.note && <p>{station.note}</p>}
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
                        {attendanceLabel(member)}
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

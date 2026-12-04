import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { StaffMember, Station } from '@stagelink/contracts';
import { MAX_COMMAND_TARGETS } from '@stagelink/contracts';
import type { RoomConnection } from '../realtime/connection';
import { attendanceLabel, dateTime, readinessLabel } from '../components/format';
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
}: {
  stations: Station[];
  publishedId: string | null;
  getServerTime: RoomConnection['getServerTime'];
  deadlineFeedback: string;
  clearDeadlineFeedback: () => void;
  blocked: boolean;
  send: SendAction;
}) {
  const submittedId = useRef<string | undefined>(undefined);
  const [text, setText] = useState('');
  const [deadline, setDeadline] = useState<DateTimeValue>({ date: '', time: '' });
  const [deadlineError, setDeadlineError] = useState('');
  const [multi, setMulti] = useState(false);
  const [singleSelection, setSingleSelection] = useState(stations[0]?.id ?? '');
  const [multiSelection, setStationIds] = useState<string[]>([]);
  const singleTarget = stations.some((station) => station.id === singleSelection) ? singleSelection : '';
  const stationIds = stations.map((station) => station.id).filter((id) => multiSelection.includes(id));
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
    if (multi ? !stationIds.length : !singleTarget) return;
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
        ...(multi ? { stationIds } : { stationId: singleTarget }),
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
      <form onSubmit={submit}>
        {(stations.length > 1 || multi) && (
          <div className="dispatch-mode" role="group" aria-label="发送范围">
            <button
              type="button"
              aria-pressed={!multi}
              disabled={blocked}
              onClick={() => setMulti(false)}
            >
              单岗位
            </button>
            <button type="button" aria-pressed={multi} disabled={blocked} onClick={() => setMulti(true)}>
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
                    setStationIds(stationIds.length === stations.length ? [] : stations.map((s) => s.id))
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
                      setStationIds(
                        checked ? [...stationIds, station.id] : stationIds.filter((id) => id !== station.id),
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
            <select
              required
              name="stationId"
              disabled={blocked}
              value={singleTarget}
              onChange={(event) => setSingleSelection(event.target.value)}
            >
              {!singleTarget && <option value="" disabled>请选择岗位</option>}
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
        <button className="primary wide" disabled={blocked || (multi ? !stationIds.length : !singleTarget)}>
          发布指令
        </button>
      </form>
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
        <h2>岗位情况</h2>
      </div>
      {station.readiness === 'ISSUE' && (
        <p className="task-issue">岗位问题 · {station.note || '待处理'}</p>
      )}
      <details className="station-update">
        <summary>更新岗位情况</summary>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            send({
              type: 'ready',
              payload: { readiness: choice, note: choice === 'ISSUE' ? note : '' },
            });
          }}
        >
          <label>
            岗位整体状态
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
            保存岗位情况
          </button>
        </form>
      </details>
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
            已准备，确认到岗
          </button>
        )}
      </div>
    </section>
  );
}

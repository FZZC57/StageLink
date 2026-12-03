import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import type { Activity } from '@stagelink/contracts';
import { api, errorMessage } from '../api';
import { FormFeedback } from '../components/FormFeedback';
import { activityStartTime } from '../components/format';
import './activities.css';

const month = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'numeric' });
const clock = new Intl.DateTimeFormat('zh-CN', { timeStyle: 'short', hourCycle: 'h23' });

function ActivityRow({ activity, open }: { activity: Activity; open: () => void }) {
  const { startsAt } = activity;
  const date = new Date(startsAt ?? NaN);
  const scheduled = startsAt !== null && Number.isFinite(date.valueOf());
  return (
    <article className="activity-card">
      {scheduled ? (
        <time className="activity-date" dateTime={startsAt} aria-label={activityStartTime(startsAt)}>
          <span className="activity-month">{month.format(date)}</span>
          <strong>{date.getDate()}</strong>
        </time>
      ) : (
        <div className="activity-date unscheduled" aria-hidden="true">
          <span className="calendar-mark" />
        </div>
      )}
      <div className="activity-details">
        <h3>
          <button className="card-link" onClick={open}>
            {activity.name}
          </button>
        </h3>
        <p className="activity-metadata">
          {activity.kind && (
            <>
              <span>{activity.kind}</span>
              <i aria-hidden="true">·</i>
            </>
          )}
          <span>{activity.location || '地点待定'}</span>
        </p>
        {activity.description && <p className="activity-description">{activity.description}</p>}
      </div>
      <span className="activity-hour">{scheduled ? clock.format(date) : '时间待定'}</span>
      <span className="activity-disclosure" aria-hidden="true" />
    </article>
  );
}

function ActivityStartFields() {
  const [date, setDate] = useState('');
  const [time, setTime] = useState('');
  return (
    <fieldset className="activity-start">
      <legend>
        开始时间 <small>可选</small>
      </legend>
      <div className="activity-start-inputs">
        <label>
          <input
            type="date"
            name="startDate"
            aria-label="开始日期"
            max="9999-12-31"
            value={date}
            required={Boolean(time)}
            onChange={(event) => setDate(event.target.value)}
          />
          {!date && <span aria-hidden="true">选择日期</span>}
        </label>
        <label>
          <input
            type="time"
            name="startTime"
            aria-label="开始时刻"
            value={time}
            required={Boolean(date)}
            onChange={(event) => setTime(event.target.value)}
          />
          {!time && <span aria-hidden="true">选择时间</span>}
        </label>
      </div>
    </fieldset>
  );
}

export function Activities({ enter }: { enter: (id: string, setup?: boolean) => void }) {
  const [activities, setActivities] = useState<Activity[] | null>(null);
  const [editing, setEditing] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const refresh = useCallback(async () => {
    setError('');
    try {
      setActivities(await api<Activity[]>('/activities'));
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  function toggleForm() {
    setEditing(!editing);
    setError('');
  }
  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const date = String(data.get('startDate') ?? '');
    const time = String(data.get('startTime') ?? '');
    setPending(true);
    setError('');
    try {
      const activity = await api<Activity>('/activities', {
        name: data.get('name'),
        kind: data.get('kind'),
        location: data.get('location'),
        description: data.get('description'),
        startsAt: date && time ? new Date(date + 'T' + time).toISOString() : null,
      });
      enter(activity.id, true);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setPending(false);
    }
  }
  return (
    <main className="workspace activity-workspace">
      <div className="page-heading">
        <h1>{editing ? '新建活动' : '活动工作台'}</h1>
        {(editing || (activities && activities.length > 0)) && (
          <button className={editing ? 'secondary' : 'primary'} onClick={toggleForm} disabled={pending}>
            {!editing && (
              <span className="activity-plus" aria-hidden="true">
                +
              </span>
            )}
            {editing ? '取消' : '新建活动'}
          </button>
        )}
      </div>
      {editing && (
        <section className="panel activity-editor" aria-label="活动信息">
          <form className="form-grid" onSubmit={create}>
            <label>
              活动名称
              <input name="name" required maxLength={80} autoFocus placeholder="输入活动名称" />
            </label>
            <label>
              活动类型
              <input name="kind" placeholder="例如讲座、比赛" maxLength={80} />
            </label>
            <label>
              活动地点
              <input name="location" placeholder="输入场地或地址" maxLength={160} />
            </label>
            <ActivityStartFields />
            <label className="span-all">
              活动说明
              <textarea name="description" maxLength={400} rows={3} />
            </label>
            <div className="activity-form-actions">
              <button className="primary" disabled={pending}>
                {pending ? '正在创建…' : '创建并进入'}
              </button>
            </div>
          </form>
        </section>
      )}
      <FormFeedback message={error} error />
      {error && !editing && (
        <button className="secondary" onClick={refresh}>
          重新加载
        </button>
      )}
      {!editing && (
        <section className="activities-list" aria-label="活动列表">
          {activities === null ? (
            !error && (
              <p className="activity-loading" role="status">
                正在读取活动…
              </p>
            )
          ) : activities.length === 0 ? (
            <div className="activity-empty">
              <span className="calendar-mark" aria-hidden="true" />
              <h2>还没有活动</h2>
              <p>创建活动后，就可以设置岗位并邀请组员。</p>
              <button className="primary" onClick={toggleForm}>
                <span className="activity-plus" aria-hidden="true">
                  +
                </span>
                新建活动
              </button>
            </div>
          ) : (
            <>
              <h2>
                我的活动 <span>{activities.length}</span>
              </h2>
              <div className="activity-group">
                {activities.map((activity) => (
                  <ActivityRow key={activity.id} activity={activity} open={() => enter(activity.id)} />
                ))}
              </div>
            </>
          )}
        </section>
      )}
    </main>
  );
}

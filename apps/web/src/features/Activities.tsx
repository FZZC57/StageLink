import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import type { Activity } from '@stagelink/contracts';
import { api, errorMessage } from '../api';
import { FormFeedback } from '../components/FormFeedback';
import { dateTime } from '../components/format';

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
    const startsAt = String(data.get('startsAt') ?? '');
    setPending(true);
    setError('');
    try {
      const activity = await api<Activity>('/activities', {
        name: data.get('name'),
        kind: data.get('kind'),
        location: data.get('location'),
        description: data.get('description'),
        startsAt: startsAt ? new Date(startsAt).toISOString() : null,
      });
      enter(activity.id, true);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setPending(false);
    }
  }
  return (
    <main className="workspace">
      <div className="page-heading">
        <div>
          <h1>活动工作台</h1>
        </div>
        {(editing || (activities && activities.length > 0)) && (
          <button className={editing ? 'secondary' : 'primary'} onClick={toggleForm} disabled={pending}>
            {editing ? '取消' : '＋ 新建活动'}
          </button>
        )}
      </div>
      {editing && (
        <section className="panel">
          <h2>新建活动</h2>
          <form className="form-grid" onSubmit={create}>
            <label>
              活动名称
              <input name="name" required maxLength={80} autoFocus />
            </label>
            <label>
              活动类型
              <input name="kind" placeholder="如：讲座" maxLength={80} />
            </label>
            <label>
              活动地点
              <input name="location" maxLength={160} />
            </label>
            <label>
              开始时间
              <input name="startsAt" type="datetime-local" />
            </label>
            <label className="span-all">
              活动说明
              <textarea name="description" maxLength={400} rows={2} />
            </label>
            <button className="primary" disabled={pending}>
              {pending ? '正在创建…' : '创建并进入'}
            </button>
          </form>
        </section>
      )}
      <FormFeedback message={error} error />
      {error && !editing && (
        <button className="secondary" onClick={refresh}>
          重新加载
        </button>
      )}
      <section className="activities-list" aria-label="活动列表">
        <div className="section-label">
          我的活动 <span>{activities?.length ?? '—'}</span>
        </div>
        {activities === null
          ? !error && (
              <p className="empty" role="status">
                正在读取活动…
              </p>
            )
          : activities.length === 0
            ? !editing && (
                <div className="empty activity-empty">
                  <h2>还没有活动</h2>
                  <p>先创建一个活动，再添加岗位和邀请组员。</p>
                  <button className="primary" onClick={toggleForm}>
                    新建活动
                  </button>
                </div>
              )
            : activities.map((activity) => (
                <article className="activity-card" key={activity.id}>
                  <header>
                    <span className="kind">{activity.kind || '活动'}</span>
                  </header>
                  <h2>
                    <button className="card-link" onClick={() => enter(activity.id)}>
                      {activity.name}
                    </button>
                  </h2>
                  {activity.description && <p>{activity.description}</p>}
                  <footer>
                    <span>{activity.location || '地点待定'}</span>
                    <time>{dateTime(activity.startsAt)}</time>
                  </footer>
                </article>
              ))}
      </section>
    </main>
  );
}

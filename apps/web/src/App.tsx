import { useCallback, useEffect, useState } from 'react';
import type { Session } from '@stagelink/contracts';
import { api, ApiError, errorMessage } from './api';
import { Brand } from './components/Brand';
import { FormFeedback } from './components/FormFeedback';
import { Access } from './features/Access';
import { Activities } from './features/Activities';
import { Room } from './features/Room';

export function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [path, setPath] = useState(() => new URL(location.href));
  const [leaving, setLeaving] = useState(false);
  const navigate = (to: string, replace = false) => {
    if (replace) history.replaceState(null, '', to);
    else history.pushState(null, '', to);
    setPath(new URL(location.href));
  };
  const refresh = useCallback(async () => {
    setError('');
    setLoading(true);
    try {
      setSession(await api<Session>('/session'));
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 401) setSession(null);
      else setError(errorMessage(cause));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  useEffect(() => {
    const update = () => setPath(new URL(location.href));
    window.addEventListener('popstate', update);
    return () => window.removeEventListener('popstate', update);
  }, []);
  async function logout() {
    setLeaving(true);
    try {
      await api('/logout', {});
      setSession(null);
      navigate('/', true);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setLeaving(false);
    }
  }
  const joining = path.pathname === '/join';
  const token = new URLSearchParams(path.hash.slice(1)).get('token') ?? '';
  const activityId =
    session?.role === 'station' ? session.activityId : path.searchParams.get('activity');
  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="top-inner">
          <Brand />
          {session && !joining ? (
            <div className="account">
              <span>{session.role === 'manager' ? '活动负责人' : '岗位人员'}</span>
              <button className="text-button" onClick={logout} disabled={leaving}>
                {leaving ? '退出中…' : '退出'}
              </button>
            </div>
          ) : (
            <span className="version">课程原型 / v0.1</span>
          )}
        </div>
      </header>
      {error ? (
        <main className="workspace">
          <FormFeedback message={error} error />
          <button className="secondary" onClick={refresh}>
            重新连接
          </button>
        </main>
      ) : loading ? (
        <main className="workspace">
          <p role="status">正在检查会话…</p>
        </main>
      ) : joining || !session ? (
        <Access
          joining={joining}
          token={token}
          onSession={(value) => {
            setSession(value);
            navigate('/', true);
          }}
        />
      ) : activityId ? (
        <Room
          key={session.actorId + activityId}
          session={session}
          activityId={activityId}
          back={() => navigate('/')}
        />
      ) : (
        <Activities enter={(id) => navigate('/?activity=' + encodeURIComponent(id))} />
      )}
      <footer className="page-footer">
        <span>StageLink</span>
        <span>校园活动执行协同平台 · v0.1</span>
      </footer>
    </div>
  );
}

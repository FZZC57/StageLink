import { useCallback, useEffect, useRef, useState } from 'react';
import type { Session } from '@stagelink/contracts';
import { api, ApiError, errorMessage } from './api';
import { Brand } from './components/Brand';
import { FormFeedback } from './components/FormFeedback';
import { Access } from './features/Access';
import { Activities } from './features/Activities';
import { Room, type RoomView } from './features/Room';

const sessionChangeKey = 'stagelink.session-change';

function managerActivitySearch(path: URL) {
  const activity = path.searchParams.get('activity');
  if (!activity) return '';
  const search = new URLSearchParams({ activity });
  const view = path.searchParams.get('view');
  if (view === 'stations' || view === 'records' || view === 'voice') search.set('view', view);
  return '?' + search.toString();
}

export function App() {
  const [{ session, endedRole }, setAuth] = useState<{
    session: Session | null;
    endedRole: Session['role'] | null;
  }>({ session: null, endedRole: null });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [path, setPath] = useState(() => new URL(location.href));
  const [leaving, setLeaving] = useState(false);
  const sessionVersion = useRef(0);
  const joining = path.pathname === '/join';
  const registering = path.pathname === '/register';
  const role = joining || path.pathname === '/station' ? 'station' : 'manager';
  const activeSession = session?.role === role ? session : null;
  const navigate = useCallback((to: string, replace = false) => {
    if (replace) history.replaceState(null, '', to);
    else history.pushState(null, '', to);
    setPath(new URL(location.href));
  }, []);
  const refresh = useCallback(
    async (showProgress = false) => {
      const version = ++sessionVersion.current;
      if (showProgress) {
        setError('');
        setLoading(true);
      }
      try {
        const next = await api<Session>('/session', undefined, role);
        if (version !== sessionVersion.current) return;
        setAuth((current) =>
          current.session?.role === next.role &&
          current.session.actorId === next.actorId &&
          current.session.username === next.username &&
          current.session.activityId === next.activityId &&
          current.session.stationId === next.stationId
            ? current
            : { session: next, endedRole: null },
        );
        setError('');
      } catch (cause) {
        if (version !== sessionVersion.current) return;
        if (cause instanceof ApiError && cause.status === 401) {
          setAuth((current) =>
            current.session
              ? { session: null, endedRole: current.session.role === role ? role : null }
              : current,
          );
          setError('');
        } else if (showProgress) setError(errorMessage(cause));
      } finally {
        if (version === sessionVersion.current) setLoading(false);
      }
    },
    [role],
  );
  useEffect(() => {
    void refresh(true);
    const onStorage = (event: StorageEvent) => {
      if (event.key === sessionChangeKey + ':' + role) void refresh();
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) void refresh();
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener('pageshow', onPageShow);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      sessionVersion.current++;
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('pageshow', onPageShow);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [refresh, role]);
  useEffect(() => {
    const update = () => setPath(new URL(location.href));
    window.addEventListener('popstate', update);
    window.addEventListener('hashchange', update);
    return () => {
      window.removeEventListener('popstate', update);
      window.removeEventListener('hashchange', update);
    };
  }, []);
  useEffect(() => {
    if (registering && activeSession && !loading) navigate('/', true);
  }, [registering, activeSession, loading, navigate]);
  function sessionChanged(value: Session | null) {
    const changedRole = value?.role ?? role;
    sessionVersion.current++;
    setAuth({ session: value, endedRole: null });
    setLoading(false);
    setError('');
    const managerDestination = value && !registering ? '/' + managerActivitySearch(path) : '/';
    navigate(changedRole === 'station' ? '/station' : managerDestination, true);
    try {
      localStorage.setItem(sessionChangeKey + ':' + changedRole, Math.random().toString());
    } catch {
      // Tabs also check the server session when they return to the foreground.
    }
  }
  async function logout() {
    setLeaving(true);
    try {
      await api('/logout', {}, role);
      sessionChanged(null);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setLeaving(false);
    }
  }
  const token = joining ? (new URLSearchParams(path.hash.slice(1)).get('token') ?? '') : null;
  const activityId =
    role === 'station'
      ? activeSession?.activityId
      : registering
        ? null
        : path.searchParams.get('activity');
  const requestedView = path.searchParams.get('view');
  const view =
    requestedView === 'voice' ||
    (role === 'manager' && (requestedView === 'records' || requestedView === 'stations'))
      ? requestedView
      : 'overview';
  function setView(next: RoomView) {
    if (next === view) return;
    const url = new URL(path);
    if (next === 'overview') url.searchParams.delete('view');
    else url.searchParams.set('view', next);
    navigate(url.pathname + url.search);
  }
  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="top-inner">
          <Brand />
          {activeSession && !joining ? (
            <div className="account">
              <div className="account-details">
                {role === 'manager' && activeSession.username && (
                  <strong className="account-name" title={activeSession.username}>
                    {activeSession.username}
                  </strong>
                )}
                <span>{role === 'manager' ? '活动负责人' : '现场工作人员'}</span>
              </div>
              <button className="text-button" onClick={logout} disabled={leaving}>
                {leaving ? '退出中…' : '退出'}
              </button>
            </div>
          ) : (
            <span className="product-name">活动执行协同台</span>
          )}
        </div>
      </header>
      {error ? (
        <main className="workspace">
          <FormFeedback message={error} error />
          <button className="secondary" onClick={() => void refresh(true)}>
            重新连接
          </button>
        </main>
      ) : loading ? (
        <main className="workspace">
          <p role="status">正在检查会话…</p>
        </main>
      ) : joining ? (
        <Access
          key={'join:' + path.hash + ':' + (activeSession?.actorId ?? '')}
          mode="station"
          token={token}
          hasStationSession={Boolean(activeSession)}
          onSession={sessionChanged}
        />
      ) : !activeSession ? (
        <Access
          key={path.pathname}
          mode={role === 'station' ? 'station' : registering ? 'register' : 'login'}
          token={null}
          managerSearch={managerActivitySearch(path)}
          sessionEnded={endedRole === role}
          onSession={sessionChanged}
        />
      ) : activityId ? (
        <Room
          key={activeSession.actorId + activityId}
          session={activeSession}
          activityId={activityId}
          checkSession={refresh}
          view={view}
          setView={setView}
          back={() => navigate('/')}
        />
      ) : (
        <Activities
          key={activeSession.actorId}
          enter={(id, setup) =>
            navigate('/?activity=' + encodeURIComponent(id) + (setup ? '&view=stations' : ''))
          }
        />
      )}
      <footer className="page-footer">
        <span>StageLink · 课程原型</span>
        {activeSession?.role === 'station' && !joining ? (
          <a href="/station" rel="bookmark">
            岗位固定入口（可收藏）
          </a>
        ) : (
          <span>v0.1</span>
        )}
      </footer>
    </div>
  );
}

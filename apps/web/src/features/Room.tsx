import { useEffect, useMemo, useSyncExternalStore } from 'react';
import type { Session } from '@stagelink/contracts';
import { RoomConnection, phaseLabel } from '../realtime/connection';
import { FormFeedback } from '../components/FormFeedback';
import { activityStartTime } from '../components/format';
import { AttendanceForm, Publish, ReadinessForm, StationsStatus, TaskList } from './Tasks';
import { Stations } from './Stations';
import { Records } from './Records';
import './room.css';

export type RoomView = 'overview' | 'stations' | 'records';

export function Room({
  session,
  activityId,
  back,
  checkSession,
  view,
  setView,
}: {
  session: Session;
  activityId: string;
  back: () => void;
  checkSession: () => Promise<void>;
  view: RoomView;
  setView: (view: RoomView) => void;
}) {
  const connection = useMemo(() => new RoomConnection(activityId, session), [activityId, session]);
  const state = useSyncExternalStore(connection.subscribe, connection.read);
  useEffect(() => {
    connection.start();
    return () => connection.stop();
  }, [connection]);
  useEffect(() => {
    if (state.phase === 'unauthorized') void checkSession();
  }, [state.phase, checkSession]);
  const snapshot = state.snapshot;
  const manager = session.role === 'manager';
  const station = snapshot?.stations.find((item) => item.id === session.stationId);
  const member = snapshot?.staff.find((item) => item.id === session.actorId);
  const presenceCurrent = state.phase === 'live';
  const blocked = state.phase !== 'live' || state.action !== 'idle';
  const toolbarFeedback = snapshot && !state.failed && state.action !== 'unknown';
  const deadlineFeedback =
    manager && snapshot && view === 'overview' && state.feedbackTarget === 'deadline';
  return (
    <main className={'workspace live-room' + (manager ? '' : ' station-workspace')}>
      {manager && (
        <button className="back" onClick={back}>
          全部活动
        </button>
      )}
      <div className="page-heading">
        <div>
          <h1>
            {(manager ? snapshot?.activity.name : station?.name) ||
              (manager ? '活动工作台' : '岗位工作台')}
          </h1>
          {snapshot && (
            <p className="activity-info">
              {[
                manager ? snapshot.activity.kind : snapshot.activity.name,
                snapshot.activity.location,
                snapshot.activity.startsAt ? activityStartTime(snapshot.activity.startsAt) : '',
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
          )}
        </div>
        <span role="status" className={'connection ' + state.phase}>
          <i />
          {phaseLabel[state.phase]}
        </span>
      </div>
      {snapshot && (
        <div className="room-toolbar">
          <nav className="room-tabs" aria-label="活动视图">
            <button
              aria-current={view === 'overview' ? 'page' : undefined}
              onClick={() => setView('overview')}
            >
              {manager ? '现场总览' : '岗位任务'}
            </button>
            {manager && (
              <button
                aria-current={view === 'stations' ? 'page' : undefined}
                onClick={() => setView('stations')}
              >
                岗位与邀请
              </button>
            )}
            <button
              aria-current={view === 'records' ? 'page' : undefined}
              onClick={() => setView('records')}
            >
              执行记录
            </button>
          </nav>
          {toolbarFeedback && <FormFeedback message={state.feedback} />}
        </div>
      )}
      {state.phase === 'unauthorized' && (
        <p role="alert" className="feedback error">
          {manager
            ? '当前会话已失效，请重新登录。'
            : '当前会话已失效，请向负责人索取本人新的人员邀请链接。'}
        </p>
      )}
      {state.phase === 'forbidden' && (
        <p role="alert" className="feedback error">
          当前账号无法打开此活动。
          {manager ? '请返回全部活动，选择自己创建的活动。' : '请向负责人获取本岗位的邀请链接。'}
        </p>
      )}
      {state.phase === 'offline' && (
        <button className="secondary" onClick={connection.resume}>
          立即重连
        </button>
      )}
      <div className="action-note">
        {!toolbarFeedback && !deadlineFeedback && (
          <FormFeedback message={state.feedback} error={state.failed} />
        )}
        {state.action === 'unknown' && (
          <div className="button-row">
            <button
              className="secondary"
              onClick={connection.verifyResult}
              disabled={state.phase !== 'live'}
            >
              核实结果
            </button>
            <button className="secondary" onClick={connection.retry} disabled={state.phase !== 'live'}>
              用原请求重试
            </button>
            <button className="text-button" onClick={connection.stopRetrying}>
              停止重试
            </button>
          </div>
        )}
      </div>
      {!snapshot ? (
        state.phase !== 'forbidden' &&
        state.phase !== 'unauthorized' && <p className="empty">正在等待服务器同步活动数据…</p>
      ) : view === 'records' ? (
        <Records snapshot={snapshot} role={session.role} />
      ) : view === 'stations' && manager ? (
        <Stations snapshot={snapshot} blocked={blocked} getServerTime={connection.getServerTime} />
      ) : manager ? (
        <>
          <div className="stats" role="group" aria-label="活动现场数据">
            <div>
              <span>在线岗位</span>
              <strong>
                {presenceCurrent ? snapshot.online.length : '—'}
                <small> / {snapshot.stations.length}</small>
              </strong>
            </div>
            <div>
              <span>在线且已准备</span>
              <strong>
                {presenceCurrent
                  ? snapshot.stations.filter(
                      (item) => item.readiness === 'READY' && snapshot.online.includes(item.id),
                    ).length
                  : '—'}
              </strong>
            </div>
            <div>
              <span>工作人员到岗</span>
              <strong>
                {snapshot.attendance.reduce((total, item) => total + item.arrivedCount, 0)}
                <small>
                  {' '}
                  / {snapshot.attendance.reduce((total, item) => total + item.invitedCount, 0)} 人
                </small>
              </strong>
            </div>
            <div>
              <span>待确认回执</span>
              <strong>{snapshot.tasks.filter((task) => task.state === 'PENDING').length}</strong>
            </div>
          </div>
          <div className="columns operations-layout">
            <Publish
              stations={snapshot.stations}
              blocked={blocked}
              send={connection.send}
              publishedId={state.publishedId}
              getServerTime={connection.getServerTime}
              deadlineFeedback={deadlineFeedback ? state.feedback : ''}
              clearDeadlineFeedback={connection.clearDeadlineFeedback}
              onAddStation={() => setView('stations')}
            />
            <div className="stack">
              <StationsStatus snapshot={snapshot} presenceCurrent={presenceCurrent} />
              <TaskList
                snapshot={snapshot}
                stationMode={false}
                blocked={blocked}
                send={connection.send}
              />
            </div>
          </div>
        </>
      ) : (
        <div className="station-desk">
          {member && <AttendanceForm member={member} blocked={blocked} send={connection.send} />}
          <TaskList snapshot={snapshot} stationMode blocked={blocked} send={connection.send} />
          {station && (
            <ReadinessForm
              key={station.id + station.readiness + station.note}
              station={station}
              blocked={blocked}
              send={connection.send}
            />
          )}
        </div>
      )}
    </main>
  );
}

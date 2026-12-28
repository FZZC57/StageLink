import { useEffect, useMemo, useSyncExternalStore } from 'react';
import type { Session } from '@stagelink/contracts';
import { RoomConnection, phaseLabel } from '../realtime/connection';
import { FormFeedback } from '../components/FormFeedback';
import { activityStartTime, displayRoster } from '../components/format';
import { AttendanceForm, Publish, ReadinessForm } from './Tasks';
import { StationOverview } from './StationOverview';
import { TaskList } from './TaskList';
import { Stations } from './Stations';
import { Records } from './Records';
import { Revise } from './Revise';
import { VoicePanel } from './VoicePanel';
import './room.css';

export type RoomView = 'overview' | 'stations' | 'records' | 'voice';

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
  const roster = useMemo(() => displayRoster(state.snapshot?.staff ?? []), [state.snapshot?.staff]);
  const snapshot = state.snapshot && { ...state.snapshot, staff: roster.members };
  const manager = session.role === 'manager';
  const station = snapshot?.stations.find((item) => item.id === session.stationId);
  const member = snapshot?.staff.find((item) => item.id === session.actorId);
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
          {!manager && station?.description && (
            <p className="station-duty">岗位职责：{station.description}</p>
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
              aria-current={view === 'voice' ? 'page' : undefined}
              onClick={() => setView('voice')}
            >
              岗位对讲
            </button>
            {manager && (
              <button
                aria-current={view === 'records' ? 'page' : undefined}
                onClick={() => setView('records')}
              >
                执行记录
              </button>
            )}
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
      {snapshot && state.phase === 'live' && (
        <VoicePanel
          activityId={activityId}
          session={session}
          stations={snapshot.stations}
          contactName={roster.contactName}
          expanded={view === 'voice'}
          openVoice={() => setView('voice')}
        />
      )}
      {!snapshot ? (
        state.phase !== 'forbidden' &&
        state.phase !== 'unauthorized' && <p className="empty">正在等待服务器同步活动数据…</p>
      ) : view === 'voice' ? (
        state.phase !== 'live' && <p className="empty">活动连接恢复后，可以重新加入对讲频道。</p>
      ) : manager && view === 'records' ? (
        <Records snapshot={snapshot} />
      ) : view === 'stations' && manager ? (
        <Stations managerId={session.actorId} snapshot={snapshot} blocked={blocked} getServerTime={connection.getServerTime} />
      ) : manager ? (
        <div className="columns operations-layout">
          <StationOverview
            snapshot={snapshot}
            live={state.phase === 'live'}
            onAddStation={() => setView('stations')}
          />
          {snapshot.stations.length > 0 && (
            <div className="command-tools">
              <Publish
                stations={snapshot.stations}
                staff={snapshot.staff}
                tasks={snapshot.tasks}
                blocked={blocked}
                send={connection.send}
                publishedId={state.successfulRequestId}
                getServerTime={connection.getServerTime}
                deadlineFeedback={deadlineFeedback ? state.feedback : ''}
                clearDeadlineFeedback={connection.clearDeadlineFeedback}
              />
              <Revise
                snapshot={snapshot}
                blocked={blocked}
                send={connection.send}
                successfulRequestId={state.successfulRequestId}
              />
            </div>
          )}
        </div>
      ) : (
        <div className="station-desk">
          {member && <AttendanceForm member={member} blocked={blocked} send={connection.send} />}
          <TaskList
            tasks={snapshot.tasks}
            members={snapshot.staff}
            operator={{ id: session.actorId, blocked, send: connection.send }}
          />
          {station && (
            <ReadinessForm
              key={station.id + station.readiness + station.note}
              station={station}
              confirmArrivalOnReady={member?.arrivedAt === null}
              blocked={blocked}
              send={connection.send}
            />
          )}
        </div>
      )}
    </main>
  );
}

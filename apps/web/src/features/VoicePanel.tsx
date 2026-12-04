import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import type { Session, Station } from '@stagelink/contracts';
import { VoiceChannel } from './voice-channel';
import './voice.css';

function ChannelControls({
  activityId,
  station,
  role,
  expanded,
  openVoice,
  children,
}: {
  activityId: string;
  station: Station;
  role: Session['role'];
  expanded: boolean;
  openVoice: () => void;
  children: ReactNode;
}) {
  const channel = useMemo(
    () => new VoiceChannel(activityId, station.id, role),
    [activityId, station.id, role],
  );
  const view = useSyncExternalStore(channel.subscribe, channel.read);
  useLayoutEffect(() => {
    if (!expanded && channel.read().mic !== 'off') channel.release();
  }, [channel, expanded]);
  useEffect(() => {
    const onHidden = () => {
      if (document.hidden && channel.read().phase !== 'idle')
        channel.leave('已离开频道，返回后可重新加入收听。');
    };
    const onPageHide = () => channel.leave();
    const onOffline = () => channel.leave('网络已断开，请联网后重新加入收听。');
    document.addEventListener('visibilitychange', onHidden);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('offline', onOffline);
    return () => {
      document.removeEventListener('visibilitychange', onHidden);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('offline', onOffline);
      channel.leave();
    };
  }, [channel]);
  const leaveButton = (
    <button className="text-button" onClick={() => channel.leave()}>
      {view.phase === 'joining' ? '取消连接' : '离开频道'}
    </button>
  );
  if (!expanded) {
    if (view.phase === 'idle') return null;
    return (
      <aside className="voice-monitor" aria-label="岗位对讲收听状态">
        <span role="status">
          <strong>{station.name}</strong> ·{' '}
          {view.phase === 'joining'
            ? '正在连接'
            : view.speaker
              ? view.speaker + ' 正在讲话'
              : '正在收听'}
        </span>
        <div className="button-row">
          <button className="text-button" onClick={openVoice}>
            返回对讲
          </button>
          {leaveButton}
        </div>
      </aside>
    );
  }
  const canRecord =
    window.isSecureContext &&
    Boolean(navigator.mediaDevices?.getUserMedia) &&
    typeof AudioWorkletNode !== 'undefined';
  return (
    <section className="panel voice-panel">
      <h2>岗位对讲</h2>
      {children}
      {view.phase === 'joined' && (
        <div className="voice-status" role="status">
          <span>频道内 {view.listeners} 人</span>
          <strong>
            {view.mic === 'on'
              ? '你正在讲话'
              : view.speaker
                ? view.speaker + ' 正在讲话'
                : view.listeners === 1
                  ? '正在等其他成员加入'
                  : '频道空闲'}
          </strong>
        </div>
      )}
      <div className="button-row">
        {view.phase === 'idle' ? (
          <button className="primary" onClick={() => void channel.join()}>
            加入收听
          </button>
        ) : (
          <>
            {view.phase === 'joined' &&
              (view.mic === 'off' ? (
                <button
                  className="primary"
                  disabled={!canRecord || view.speaker !== null || view.listeners < 2}
                  onClick={() => void channel.talk()}
                >
                  开始讲话
                </button>
              ) : (
                <button className="secondary" onClick={channel.release}>
                  {view.mic === 'on' ? '结束讲话' : '取消讲话'}
                </button>
              ))}
            {leaveButton}
          </>
        )}
      </div>
      {view.phase === 'joining' && <p role="status">正在连接频道…</p>}
      {view.mic === 'opening' && <p role="status">正在启用麦克风，请在浏览器中允许访问。</p>}
      {view.mic === 'asking' && <p role="status">正在申请讲话…</p>}
      {!canRecord && (
        <p className="muted">
          {window.isSecureContext
            ? '当前浏览器仅支持收听。'
            : '当前地址可收听。手机讲话请使用受信任的 HTTPS 地址，电脑本机可以使用 localhost。'}
        </p>
      )}
      {view.notice && (
        <p role="status" className="feedback">
          {view.notice}
        </p>
      )}
    </section>
  );
}

export function VoicePanel({
  activityId,
  session,
  stations,
  expanded,
  openVoice,
}: {
  activityId: string;
  session: Session;
  stations: Station[];
  expanded: boolean;
  openVoice: () => void;
}) {
  const [selection, setSelection] = useState('');
  const manager = session.role === 'manager';
  const station = manager
    ? (stations.find((item) => item.id === selection) ?? stations[0])
    : stations.find((item) => item.id === session.stationId);
  if (!station)
    return expanded ? (
      <section className="panel voice-panel">
        <h2>岗位对讲</h2>
        <p className="empty">请先添加岗位，再开启对讲。</p>
      </section>
    ) : null;
  return (
    <ChannelControls
      key={station.id}
      activityId={activityId}
      station={station}
      role={session.role}
      expanded={expanded}
      openVoice={openVoice}
    >
      {manager ? (
        <label>
          对讲岗位
          <select value={station.id} onChange={(event) => setSelection(event.target.value)}>
            {stations.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <p className="muted">{station.name}频道</p>
      )}
    </ChannelControls>
  );
}

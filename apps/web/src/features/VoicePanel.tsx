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

type ContactName = (stationId: string, participant: string | undefined, name: string) => string;

function ChannelControls({
  activityId,
  station,
  role,
  contactName,
  expanded,
  openVoice,
  children,
}: {
  activityId: string;
  station: Station;
  role: Session['role'];
  contactName: ContactName;
  expanded: boolean;
  openVoice: () => void;
  children: ReactNode;
}) {
  const channel = useMemo(
    () => new VoiceChannel(activityId, station.id, role),
    [activityId, station.id, role],
  );
  const view = useSyncExternalStore(channel.subscribe, channel.read);
  const [target, setTarget] = useState('');
  const contact = view.contacts?.find((item) => item.participant === target);
  const call = view.call && {
    ...view.call,
    name: contactName(station.id, view.call.participant, view.call.name),
  };
  const speaker = view.speaker && contactName(station.id, view.speakerParticipant, view.speaker);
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
            : call?.phase === 'incoming' ? call.name + ' 邀请单独对讲'
            : call?.phase === 'outgoing' ? '正在呼叫' + call.name
            : call?.phase === 'active' ? '与' + call.name + ' 单独对讲'
            : speaker ? speaker + ' 正在讲话' : '正在收听'}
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
      {!call && <p className="muted">同一岗位的听众共享频道，一次一人讲话。</p>}
      {view.phase === 'joined' && (
        <div className="voice-status" role="status">
          <span>{call?.phase === 'active' ? '单独对讲 · ' + call.name : '频道内 ' + view.listeners + ' 人'}</span>
          <strong>
            {call?.phase === 'incoming' ? call.name + ' 邀请你单独对讲'
              : call?.phase === 'outgoing' ? '等待' + call.name + '接听'
              : view.mic === 'on'
              ? '你正在讲话'
              : speaker
                ? speaker + ' 正在讲话'
                : view.listeners === 1
                  ? '正在等其他成员加入'
                  : call?.phase === 'active' ? '只有你们两人能收听' : '频道空闲'}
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
            {call?.phase === 'incoming' && (
              <button className="primary" onClick={() => channel.answer('accept')}>接听</button>
            )}
            {view.phase === 'joined' && (!call || call.phase === 'active') &&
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
            {call && (
              <button className="secondary" onClick={() => channel.answer('end')}>
                {call.phase === 'active' ? '结束单独对讲' : call.phase === 'incoming' ? '拒绝' : '取消呼叫'}
              </button>
            )}
            {leaveButton}
          </>
        )}
      </div>
      {view.phase === 'joined' && !call && view.contacts && (
        <details className="voice-direct">
          <summary>单独呼叫</summary>
          {view.contacts.length > 0 ? (
            <div>
              <label>
                同频道联系人
                <select value={contact?.participant ?? ''} onChange={(event) => setTarget(event.target.value)}>
                  <option value="">选择一人</option>
                  {view.contacts.map((person) => (
                    <option key={person.participant} value={person.participant}>
                      {contactName(station.id, person.participant, person.name)}
                    </option>
                  ))}
                </select>
              </label>
              <button className="secondary" disabled={!contact || view.mic !== 'off'}
                onClick={() => contact && channel.invite(contact.participant)}>发起呼叫</button>
            </div>
          ) : <p className="muted">等待同事加入本岗频道并空闲后，即可单独呼叫。</p>}
        </details>
      )}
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
  contactName,
  expanded,
  openVoice,
}: {
  activityId: string;
  session: Session;
  stations: Station[];
  contactName: ContactName;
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
      contactName={contactName}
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

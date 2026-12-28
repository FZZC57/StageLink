import { useEffect, useReducer, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { Snapshot, Station } from '@stagelink/contracts';
import { MAX_STAFF_INVITATIONS, staffInvitationInputSchema } from '@stagelink/contracts';
import { api, ApiError, errorMessage, newRequestId } from '../api';
import { FormFeedback } from '../components/FormFeedback';
import { attendanceLabel, dateTime } from '../components/format';
import { InvitationLink, type Invite } from './InvitationLink';

type StaffMember = Snapshot['staff'][number];
type MemberAction = 'renew' | 'withdraw' | 'replace' | 'retire';
const memberActionLabels = {
  withdraw: { confirm: '确认撤回', cancel: '保留名额' },
  replace: { confirm: '确认更换成员', cancel: '取消更换' },
  retire: { confirm: '确认移出成员', cancel: '保留成员' },
};

const INVITATION_COLLAPSE_THRESHOLD = 3;

function StationInvitations({
  managerId,
  activityId,
  station,
  members,
  blocked,
  serverTime,
  onRemoved,
}: {
  managerId: string;
  activityId: string;
  station: Station;
  members: StaffMember[];
  blocked: boolean;
  serverTime: number | null;
  onRemoved: (name: string) => void;
}) {
  const storageKey = ['stagelink', 'unverified-invitations', managerId, activityId, station.id].join(':');
  const [batch, setBatch] = useState<{ count: number; requestId: string } | null>(() => {
    try {
      const stored = sessionStorage.getItem(storageKey);
      if (stored) return staffInvitationInputSchema.required().parse(JSON.parse(stored));
    } catch {
      // 不将损坏的旧缓存当成待执行请求。
    }
    return null;
  });
  const sendingBatch = useRef(false);
  const [count, setCount] = useState(String(batch?.count ?? 1));
  const [invitations, setInvitations] = useState<Record<string, Invite>>({});
  const [expanded, setExpanded] = useState<string | null>(null);
  const [listMode, setListMode] = useState<'auto' | 'open' | 'closed'>('auto');
  const [confirmRemoval, setConfirmRemoval] = useState(false);
  const [confirmation, setConfirmation] = useState<{
    memberId: string;
    action: Exclude<MemberAction, 'renew'>;
  } | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const base = '/activities/' + activityId + '/stations/' + station.id + '/invitations';
  const listId = 'member-invitations-' + station.id;
  const arrivedCount = members.filter((member) => member.arrivedAt !== null).length;
  const waitingCount = members.length - arrivedCount;
  function isExpired(member: StaffMember) {
    return serverTime !== null && member.inviteExpiresAt !== null && member.inviteExpiresAt <= serverTime;
  }
  const expiredCount = members.filter(isExpired).length;
  const isListExpanded =
    listMode === 'open' || (listMode === 'auto' && members.length <= INVITATION_COLLAPSE_THRESHOLD);
  const previewMember =
    !isListExpanded && expanded && invitations[expanded]
      ? (members.find((member) => member.id === expanded) ?? null)
      : null;
  const visibleMembers = isListExpanded ? members : previewMember ? [previewMember] : [];
  const hiddenCount = members.length - visibleMembers.length;

  function collapseAll() {
    setListMode('closed');
    setExpanded(null);
    setConfirmation(null);
  }

  function forgetBatch(requestId: string) {
    setBatch((current) => current?.requestId === requestId ? null : current);
    try {
      // 离开再进入本页后，旧组件的响应可能晚于下一批的提交。
      const stored = sessionStorage.getItem(storageKey);
      if (stored && JSON.parse(stored)?.requestId === requestId) sessionStorage.removeItem(storageKey);
    } catch {
      // 限制存储的浏览器仍可核实本页内的邀请。
    }
  }

  async function generate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sendingBatch.current) return;
    const operation = batch ?? { count: Number(count), requestId: newRequestId() };
    let savedForRefresh = true;
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(operation));
    } catch {
      savedForRefresh = false;
    }
    sendingBatch.current = true;
    setBatch(operation);
    setConfirmation(null);
    setPending('batch');
    setError('');
    setNotice('');
    try {
      const response = await api<{ invitations: Invite[] }>(base, operation);
      setInvitations((saved) => ({
        ...saved,
        ...Object.fromEntries(response.invitations.map((invite) => [invite.memberId, invite])),
      }));
      setExpanded(response.invitations[0]?.memberId ?? null);
      if (response.invitations.length > INVITATION_COLLAPSE_THRESHOLD) {
        setListMode('auto');
      }
      forgetBatch(operation.requestId);
      setNotice(batch
        ? '已核实原批次，共生成 ' + operation.count + ' 份邀请，目前仍有效 ' + response.invitations.length + ' 份。'
        : '已新增 ' + response.invitations.length + ' 份成员邀请，请逐人分发。');
    } catch (cause) {
      if (cause instanceof ApiError && (cause.status === 400 || cause.code === 'REQUEST_CONFLICT')) {
        forgetBatch(operation.requestId);
        setError(errorMessage(cause));
      } else {
        const message = cause instanceof ApiError ? errorMessage(cause) : '尚未收到邀请结果';
        setError(message + (savedForRefresh ? '，请重试原批次。' : '，请保留当前页面并重试原批次。'));
      }
    } finally {
      sendingBatch.current = false;
      setPending(null);
    }
  }
  async function updateMember(member: StaffMember, action: MemberAction) {
    if (action === 'renew') setConfirmation(null);
    setPending(action + '/' + member.id);
    setError('');
    setNotice('');
    try {
      const invite = await api<Invite | undefined>(base + '/' + member.id + '/' + action, {});
      setInvitations((saved) => {
        const next = { ...saved };
        delete next[member.id];
        if (invite) next[invite.memberId] = invite;
        return next;
      });
      setExpanded((id) => invite?.memberId ?? (id === member.id ? null : id));
      setConfirmation(null);
      if (action === 'replace') {
        setNotice('已换下「' + member.name + '」。请将新邀请发给接替的成员。');
      } else if (action === 'withdraw') {
        setNotice('已撤回「' + member.name + '」的名额。');
      } else if (action === 'retire') {
        setNotice('已将「' + member.name + '」移出岗位，应到人数减少 1 人。');
      } else if (invite && member.hasJoined && member.name !== invite.name) {
        setNotice('已补发给「' + member.name + '」。换设备时请填写原称呼「' + invite.name + '」，无需输入系统编号。');
      } else {
        setNotice(
          member.hasJoined
            ? '已补发给「' + member.name + '」。换设备时请填写原称呼，到岗和回执记录会保留。'
            : '已补发这份邀请，原链接已失效。',
        );
      }
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setPending(null);
    }
  }
  async function removeStation() {
    setPending('remove');
    setError('');
    setNotice('');
    try {
      await api('/activities/' + activityId + '/stations/' + station.id + '/remove', {});
      onRemoved(station.name);
      setConfirmRemoval(false);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setPending(null);
    }
  }
  return (
    <article className="invite-row" data-station-id={station.id}>
      <div className="invite-head">
        <div>
          <h3>{station.name}</h3>
          {station.description && <p className="muted">{station.description}</p>}
        </div>
        <div className="station-management">
          <span className="count">到岗 {arrivedCount} / {members.length} 人</span>
          <button
            type="button"
            className="text-button remove-station"
            aria-expanded={confirmRemoval}
            aria-controls={'remove-station-' + station.id}
            disabled={blocked || pending !== null}
            onClick={() => setConfirmRemoval(!confirmRemoval)}
          >
            删除岗位
          </button>
        </div>
      </div>
      {confirmRemoval && (
        <div className="station-removal-confirm" id={'remove-station-' + station.id}>
          <p>删除「{station.name}」后，成员将退出岗位和对讲，邀请链接失效。已有指令和回执可在执行记录中查看。</p>
          <div className="button-row">
            <button type="button" className="secondary" disabled={pending !== null} onClick={() => setConfirmRemoval(false)}>
              取消删除
            </button>
            <button type="button" className="secondary remove-station" disabled={blocked || pending !== null} onClick={removeStation}>
              {pending === 'remove' ? '正在删除…' : '确认删除岗位'}
            </button>
          </div>
        </div>
      )}
      <form className="invitation-count" onSubmit={generate}>
        <label>
          本次邀请人数
          <input
            type="number"
            min={1}
            max={MAX_STAFF_INVITATIONS}
            required
            value={count}
            onChange={(event) => setCount(event.target.value)}
            disabled={blocked || pending !== null || batch !== null}
          />
        </label>
        <button className="secondary" disabled={blocked || pending !== null}>
          {pending === 'batch' ? '正在处理…' : batch ? '重试原批次' : '生成人员邀请'}
        </button>
      </form>
      {members.length === 0 ? (
        <p className="muted">尚未邀请成员。</p>
      ) : (
        <>
          <div className="invitation-summary-bar">
            <div className="invitation-summary-text">
              <span>
                {isListExpanded
                  ? '已展开全部 ' + members.length + ' 人'
                  : previewMember
                    ? '仅展开当前 1 条，其余 ' + hiddenCount + ' 人已折叠'
                    : '已折叠 ' + members.length + ' 人'}
              </span>
              <small>
                已到岗 {arrivedCount} · 未到岗 {waitingCount}
                {expiredCount > 0 && (
                  <span className="invitation-expired"> · {expiredCount} 份已过期</span>
                )}
              </small>
            </div>
            <div className="invitation-summary-actions">
              {isListExpanded ? (
                <button
                  type="button"
                  className="text-button invitation-toggle"
                  aria-expanded={true}
                  aria-controls={listId}
                  onClick={collapseAll}
                >
                  收起名单
                </button>
              ) : (
                <>
                  {previewMember && (
                    <button type="button" className="text-button" onClick={collapseAll}>
                      全部收起
                    </button>
                  )}
                  <button
                    type="button"
                    className="secondary invitation-toggle"
                    aria-expanded={false}
                    aria-controls={listId}
                    onClick={() => setListMode('open')}
                  >
                    展开全部 {members.length} 人
                  </button>
                </>
              )}
            </div>
          </div>
          <ul id={listId} className="member-invitations" hidden={visibleMembers.length === 0}>
            {visibleMembers.map((member) => {
              const invite = invitations[member.id];
              const showLink = expanded === member.id && invite;
              const replaced =
                invite &&
                (member.inviteVersion && invite.inviteVersion
                  ? member.inviteVersion !== invite.inviteVersion
                  : member.inviteExpiresAt !== invite.expiresAt);
              const unclaimed = member.hasJoined === false && member.arrivedAt === null;
              const canManage = unclaimed || member.hasJoined === true;
              const action = confirmation?.memberId === member.id ? confirmation.action : null;
              const confirming = action === 'withdraw' ? unclaimed : member.hasJoined && action !== null;
              const expired = isExpired(member);
              return (
                <li key={member.id} data-member-id={member.id}>
                  <div className="member-heading">
                    <strong>{member.name || '待加入人员'}</strong>
                    <span className={'pill ' + (member.arrivedAt !== null ? 'COMPLETED' : 'PENDING')}>
                      {attendanceLabel(member)}
                    </span>
                  </div>
                  {member.arrivedAt !== null && <small>到岗时间 {dateTime(member.arrivedAt)}</small>}
                  {expired && (
                    <small className="invitation-expired">邀请已过期，请补发</small>
                  )}
                  <div className="button-row">
                    {invite && (
                      <button
                        className="text-button"
                        aria-expanded={expanded === member.id}
                        onClick={() => setExpanded(expanded === member.id ? null : member.id)}
                      >
                        {expanded === member.id ? '收起加入链接' : '查看加入链接'}
                      </button>
                    )}
                    <button
                      className="secondary"
                      disabled={blocked || pending !== null}
                      onClick={() => updateMember(member, 'renew')}
                    >
                      {pending === 'renew/' + member.id ? '正在补发…' : '补发加入链接'}
                    </button>
                    {canManage && !confirming && (
                      <button
                        className="text-button"
                        disabled={blocked || pending !== null}
                        onClick={() => setConfirmation({ memberId: member.id, action: unclaimed ? 'withdraw' : 'replace' })}
                      >
                        {unclaimed ? '撤回名额' : '更换成员'}
                      </button>
                    )}
                    {member.hasJoined && !confirming && (
                      <button
                        className="text-button remove-station"
                        disabled={blocked || pending !== null}
                        onClick={() => setConfirmation({ memberId: member.id, action: 'retire' })}
                      >
                        移出成员
                      </button>
                    )}
                  </div>
                  {canManage && confirming && action && (
                    <div>
                      {action === 'withdraw' ? (
                        <p>撤回「{member.name}」后，加入链接立即失效，岗位应到人数减少 1 人。</p>
                      ) : action === 'retire' ? (
                        <p>移出「{member.name}」后，岗位应到人数减少 1 人。该成员将退出岗位和对讲，已有到岗和回执记录保留。</p>
                      ) : (
                        <p>
                          更换后，「{member.name}」会立即退出岗位，原到岗和回执记录保留。
                          新成员使用新链接加入并确认到岗，岗位应到人数不变。
                        </p>
                      )}
                      <div className="button-row">
                        <button
                          className="secondary"
                          disabled={blocked || pending !== null}
                          onClick={() => updateMember(member, action)}
                        >
                          {memberActionLabels[action].confirm}
                        </button>
                        <button
                          className="text-button"
                          disabled={pending !== null}
                          onClick={() => setConfirmation(null)}
                        >
                          {memberActionLabels[action].cancel}
                        </button>
                      </div>
                    </div>
                  )}
                  {showLink &&
                    (member.inviteExpiresAt === null ? (
                      <p className="muted">此邀请已使用。如需更换设备，请补发此人的邀请。</p>
                    ) : replaced ? (
                      <p className="muted">这份邀请已被替换，请使用最新补发的链接。</p>
                    ) : (
                      <InvitationLink key={invite.url} invite={invite} expired={expired} />
                    ))}
                </li>
              );
            })}
          </ul>
          {isListExpanded && members.length > INVITATION_COLLAPSE_THRESHOLD && (
            <div className="invitation-collapse-footer">
              <button type="button" className="text-button" onClick={collapseAll}>
                收起名单（共 {members.length} 人）
              </button>
            </div>
          )}
        </>
      )}
      <FormFeedback error message={error} />
      <FormFeedback message={notice} />
    </article>
  );
}

export function Stations({
  managerId,
  snapshot,
  blocked,
  getServerTime,
}: {
  managerId: string;
  snapshot: Snapshot;
  blocked: boolean;
  getServerTime: () => number | null;
}) {
  const [, refreshTime] = useReducer((revision: number) => revision + 1, 0);
  const serverTime = getServerTime();
  let nextExpiry = Infinity;
  for (const { inviteExpiresAt } of snapshot.staff) {
    if (serverTime !== null && inviteExpiresAt !== null && inviteExpiresAt > serverTime) {
      nextExpiry = Math.min(nextExpiry, inviteExpiresAt);
    }
  }
  useEffect(() => {
    if (!Number.isFinite(nextExpiry) || serverTime === null) return;
    const remaining = nextExpiry - (getServerTime() ?? serverTime);
    const timer = window.setTimeout(refreshTime, Math.max(0, Math.min(remaining, 2_147_483_647)));
    return () => window.clearTimeout(timer);
  }, [nextExpiry, serverTime, getServerTime, snapshot.staff]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    setPending(true);
    setError('');
    setNotice('');
    try {
      const station = await api<Station>('/activities/' + snapshot.activity.id + '/stations', {
        name: data.get('name'),
        description: data.get('description'),
      });
      form.reset();
      setNotice('已添加「' + station.name + '」');
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setPending(false);
    }
  }
  return (
    <div className={'columns invite-layout' + (snapshot.stations.length ? '' : ' first-station')}>
      <section className="panel">
        <h2>工作人员邀请</h2>
        <FormFeedback message={notice} />
        <details className="invite-instructions">
          <summary>人数调整与邀请说明</summary>
          <p>邀请下一位工作人员时，点击「生成人员邀请」新增名额。每次可新增 1–{MAX_STAFF_INVITATIONS} 人，请把不同的链接分别发给本人。</p>
          <p>减少人手时，未领取的名额可以撤回，已加入的工作人员可以移出。</p>
          <p>本人换设备时，补发加入链接。本人用原称呼加入后，旧设备退出，到岗和回执记录保留。</p>
          <p>由另一人接班时，选择「更换成员」，将新邀请发给接班人，由接班人确认到岗。</p>
        </details>
        {snapshot.stations.length === 0 && <p className="empty">请先按现场工作职责添加岗位，再向各岗工作人员分发邀请。</p>}
        {snapshot.stations.map((station) => (
          <StationInvitations
            key={managerId + '/' + station.id}
            managerId={managerId}
            activityId={snapshot.activity.id}
            station={station}
            members={snapshot.staff.filter((member) => member.stationId === station.id)}
            blocked={blocked}
            serverTime={serverTime}
            onRemoved={(name) => setNotice('已删除「' + name + '」。')}
          />
        ))}
      </section>
      <section className="panel">
        <h2>添加岗位</h2>
        <form onSubmit={create}>
          <label>
            岗位名称
            <input name="name" required maxLength={80} placeholder="例如：入口签到、赛道引导、物资发放" />
          </label>
          <label>
            岗位职责
            <textarea rows={3} name="description" maxLength={400} />
          </label>
          <button className="primary" disabled={blocked || pending}>
            {pending ? '正在添加…' : '添加岗位'}
          </button>
        </form>
        <FormFeedback error message={error} />
      </section>
    </div>
  );
}

import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import QRCode from 'qrcode';
import type { Snapshot, Station } from '@stagelink/contracts';
import { MAX_STAFF_INVITATIONS } from '@stagelink/contracts';
import { api, errorMessage } from '../api';
import { FormFeedback } from '../components/FormFeedback';
import { dateTime } from '../components/format';

type Invite = { memberId: string; name: string; url: string; expiresAt: number };
type StaffMember = Snapshot['staff'][number];
const INVITATION_COLLAPSE_THRESHOLD = 3;

function isLoopbackInvite(url: string) {
  const hostname = new URL(url).hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '');
  return (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname === '::1' ||
    /^127(?:\.\d{1,3}){3}$/.test(hostname)
  );
}

function InvitationLink({ invite }: { invite: Invite }) {
  const [qr, setQr] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const link = useRef<HTMLInputElement>(null);
  const localOnly = isLoopbackInvite(invite.url);
  const [expired, setExpired] = useState(() => invite.expiresAt <= Date.now());
  useEffect(() => {
    const timer = window.setTimeout(() => setExpired(true), Math.max(0, invite.expiresAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [invite.expiresAt]);
  useEffect(() => {
    let active = true;
    setQr('');
    setError('');
    setNotice('');
    if (!localOnly && !expired)
      void QRCode.toDataURL(invite.url, { width: 224, margin: 4, errorCorrectionLevel: 'M' })
        .then((value) => {
          if (active) setQr(value);
        })
        .catch(() => {
          if (active) setError('二维码未能生成，可以复制完整加入链接。');
        });
    return () => {
      active = false;
    };
  }, [invite, localOnly, expired]);
  async function copy() {
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(invite.url);
      else {
        link.current?.select();
        if (!document.execCommand('copy')) throw new Error();
      }
      setNotice(localOnly ? '已复制本机链接，仅供这台电脑使用' : '已复制人员邀请链接');
    } catch {
      link.current?.select();
      setNotice('请长按或按 Ctrl+C 复制选中的链接。');
    }
  }
  return (
    <div className={'invite-result' + (localOnly || expired ? ' local-invite' : '')}>
      {!localOnly && !expired && qr && (
        <img alt={invite.name + '加入二维码'} width={144} height={144} src={qr} />
      )}
      <div>
        {localOnly ? (
          <div className="feedback error" role="alert">
            <p>当前邀请仅本机可用，手机无法通过此链接访问。</p>
            <p>
              请先在电脑终端运行 <code>npm run start:lan</code>
              ，再从终端显示的手机访问地址登录，为此人补发邀请。手机与电脑需连接同一网络。
            </p>
          </div>
        ) : (
          <p>此邀请限一位工作人员加入</p>
        )}
        {expired ? (
          <p className="feedback error" role="alert">
            邀请已过期，请补发此人的加入链接。
          </p>
        ) : (
          <small>一次有效 · {dateTime(invite.expiresAt)} 前使用</small>
        )}
        <label>
          {localOnly ? '本机加入链接' : '加入链接'}
          <input readOnly ref={link} value={invite.url} onFocus={(event) => event.target.select()} />
        </label>
        <div className="button-row">
          <button className="secondary" onClick={copy} disabled={expired}>
            {localOnly ? '复制本机链接' : '复制链接'}
          </button>
          {!expired && (
            <a className="secondary" href={invite.url} target="_blank" rel="noopener noreferrer">
              在新标签页打开
            </a>
          )}
        </div>
        <FormFeedback error message={error} />
        <FormFeedback message={notice} />
      </div>
    </div>
  );
}

function StationInvitations({
  activityId,
  station,
  members,
  blocked,
}: {
  activityId: string;
  station: Station;
  members: StaffMember[];
  blocked: boolean;
}) {
  const [count, setCount] = useState('1');
  const [invitations, setInvitations] = useState<Record<string, Invite>>({});
  const [expanded, setExpanded] = useState<string | null>(null);
  const [listMode, setListMode] = useState<'auto' | 'open' | 'closed'>('auto');
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const base = '/activities/' + activityId + '/stations/' + station.id + '/invitations';
  const listId = 'member-invitations-' + station.id;
  const now = Date.now();
  const arrivedCount = members.filter((member) => member.arrivedAt !== null).length;
  const waitingCount = members.length - arrivedCount;
  const expiredCount = members.filter(
    (member) => member.inviteExpiresAt !== null && member.inviteExpiresAt <= now,
  ).length;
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
  }

  async function generate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending('batch');
    setError('');
    setNotice('');
    try {
      const response = await api<{ invitations: Invite[] }>(base, { count: Number(count) });
      setInvitations((saved) => ({
        ...saved,
        ...Object.fromEntries(response.invitations.map((invite) => [invite.memberId, invite])),
      }));
      setExpanded(response.invitations[0]?.memberId ?? null);
      if (response.invitations.length > INVITATION_COLLAPSE_THRESHOLD) {
        setListMode('auto');
      }
      const nextTotal = members.length + response.invitations.length;
      const willCollapse =
        response.invitations.length > INVITATION_COLLAPSE_THRESHOLD ||
        listMode === 'closed' ||
        (listMode === 'auto' && nextTotal > INVITATION_COLLAPSE_THRESHOLD);
      setNotice(
        '已新增 ' +
          response.invitations.length +
          ' 位工作人员的邀请，请逐人分发。' +
          (willCollapse && nextTotal > 1 ? '其余人员已自动折叠，可按需展开全部名单。' : ''),
      );
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setPending(null);
    }
  }
  async function renew(memberId: string) {
    setPending(memberId);
    setError('');
    setNotice('');
    try {
      const invite = await api<Invite>(base + '/' + memberId + '/renew', {});
      setInvitations((saved) => ({ ...saved, [memberId]: invite }));
      setExpanded(memberId);
      setNotice('已补发此人的邀请，工作人员总数不变。旧链接已失效，新设备加入后此人的旧设备退出。');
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
        <span className="count">
          到岗 {arrivedCount} / {members.length} 人
        </span>
      </div>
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
            disabled={blocked || pending !== null}
          />
        </label>
        <button className="secondary" disabled={blocked || pending !== null}>
          {pending === 'batch' ? '正在生成…' : '生成人员邀请'}
        </button>
      </form>
      {members.length === 0 ? (
        <p className="muted">尚未邀请工作人员。</p>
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
                已到岗 {arrivedCount} · 待到岗 {waitingCount}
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
          {visibleMembers.length > 0 && (
            <ul id={listId} className="member-invitations">
              {visibleMembers.map((member) => {
                const invite = invitations[member.id];
                const showLink = expanded === member.id && invite;
                return (
                  <li key={member.id} data-member-id={member.id}>
                    <div className="member-heading">
                      <strong>{member.name || '待加入人员'}</strong>
                      <span className={'pill ' + (member.arrivedAt !== null ? 'COMPLETED' : 'PENDING')}>
                        {member.arrivedAt !== null ? '已到岗' : '待到岗'}
                      </span>
                    </div>
                    {member.arrivedAt !== null && <small>到岗时间 {dateTime(member.arrivedAt)}</small>}
                    {member.inviteExpiresAt !== null && member.inviteExpiresAt <= now && (
                      <small className="invitation-expired">邀请已过期，请补发</small>
                    )}
                    <div className="button-row">
                      {invite && (
                        <button
                          type="button"
                          className="text-button"
                          aria-expanded={expanded === member.id}
                          onClick={() => setExpanded(expanded === member.id ? null : member.id)}
                        >
                          {expanded === member.id ? '收起加入链接' : '查看加入链接'}
                        </button>
                      )}
                      <button
                        type="button"
                        className="secondary"
                        disabled={blocked || pending !== null}
                        onClick={() => renew(member.id)}
                      >
                        {pending === member.id ? '正在补发…' : '补发加入链接'}
                      </button>
                    </div>
                    {showLink &&
                      (member.inviteExpiresAt === null ? (
                        <p className="muted">此邀请已使用。如需更换设备，请补发此人的邀请。</p>
                      ) : member.inviteExpiresAt > invite.expiresAt ? (
                        <p className="muted">这份邀请已被补发的链接替换。请使用最新链接。</p>
                      ) : (
                        <InvitationLink key={invite.url} invite={invite} />
                      ))}
                  </li>
                );
              })}
            </ul>
          )}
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

export function Stations({ snapshot, blocked }: { snapshot: Snapshot; blocked: boolean }) {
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
        <h2>人员邀请</h2>
        <details className="invite-instructions">
          <summary>邀请与补发说明</summary>
          <p>一人一份邀请，每次可新增 1–{MAX_STAFF_INVITATIONS} 人。链接仅限使用一次。</p>
          <p>补发给同一人会替换旧链接。对方在新设备加入后，旧设备将退出。</p>
        </details>
        {snapshot.stations.length === 0 && <p className="empty">请先添加一个岗位。</p>}
        {snapshot.stations.map((station) => (
          <StationInvitations
            key={station.id}
            activityId={snapshot.activity.id}
            station={station}
            members={snapshot.staff.filter((member) => member.stationId === station.id)}
            blocked={blocked}
          />
        ))}
      </section>
      <section className="panel">
        <h2>添加岗位</h2>
        <form onSubmit={create}>
          <label>
            岗位名称
            <input name="name" required maxLength={80} />
          </label>
          <label>
            岗位说明
            <textarea rows={3} name="description" maxLength={400} />
          </label>
          <button className="primary" disabled={blocked || pending}>
            {pending ? '正在添加…' : '添加岗位'}
          </button>
        </form>
        <FormFeedback error message={error} />
        <FormFeedback message={notice} />
      </section>
    </div>
  );
}

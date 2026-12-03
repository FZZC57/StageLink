import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import QRCode from 'qrcode';
import type { Snapshot, Station } from '@stagelink/contracts';
import { api, errorMessage } from '../api';
import { FormFeedback } from '../components/FormFeedback';
import { dateTime } from '../components/format';

type Invite = { url: string; expiresAt: number };

function Invitation({
  activityId,
  station,
  blocked,
}: {
  activityId: string;
  station: Station;
  blocked: boolean;
}) {
  const [invite, setInvite] = useState<Invite | null>(null);
  const [qr, setQr] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const link = useRef<HTMLInputElement>(null);
  useEffect(() => {
    let active = true;
    setQr('');
    if (invite)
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
  }, [invite]);
  async function generate() {
    setPending(true);
    setError('');
    setNotice('');
    try {
      setInvite(
        await api<Invite>('/activities/' + activityId + '/stations/' + station.id + '/invite', {}),
      );
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setPending(false);
    }
  }
  async function copy() {
    if (!invite) return;
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(invite.url);
      else {
        link.current?.select();
        if (!document.execCommand('copy')) throw new Error();
      }
      setNotice('已复制岗位链接');
    } catch {
      link.current?.select();
      setNotice('请长按或按 Ctrl+C 复制选中的链接。');
    }
  }
  return (
    <article className="invite-row">
      <div className="invite-head">
        <div>
          <h3>{station.name}</h3>
          {station.description && <p className="muted">{station.description}</p>}
        </div>
        <button className="secondary" disabled={blocked || pending} onClick={generate}>
          {pending ? '正在生成…' : invite ? '重新生成' : '生成加入链接'}
        </button>
      </div>
      {invite && (
        <div className="invite-result">
          {qr && <img alt={station.name + '加入二维码'} width={144} height={144} src={qr} />}
          <div>
            <p>扫码加入「{station.name}」</p>
            <small>一次有效 · {dateTime(invite.expiresAt)} 前使用</small>
            <label>
              加入链接
              <input readOnly ref={link} value={invite.url} onFocus={(event) => event.target.select()} />
            </label>
            <div className="button-row">
              <button className="secondary" onClick={copy}>
                复制链接
              </button>
              <a className="secondary" href={invite.url} target="_blank" rel="noopener noreferrer">
                在新标签页打开
              </a>
            </div>
          </div>
        </div>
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
    <div className="columns">
      <section className="panel">
        <h2>岗位邀请</h2>
        <p className="muted">每个链接限用一次。重新生成后，之前未使用的链接失效。</p>
        {snapshot.stations.length === 0 && <p className="empty">请先添加一个岗位。</p>}
        {snapshot.stations.map((station) => (
          <Invitation
            key={station.id}
            activityId={snapshot.activity.id}
            station={station}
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

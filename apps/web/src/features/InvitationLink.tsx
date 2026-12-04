import { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { FormFeedback } from '../components/FormFeedback';
import { dateTime } from '../components/format';

export type Invite = {
  memberId: string;
  name: string;
  url: string;
  expiresAt: number;
  inviteVersion?: string;
};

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

export function InvitationLink({ invite, expired }: { invite: Invite; expired: boolean }) {
  const [qr, setQr] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const link = useRef<HTMLInputElement>(null);
  const healthLink = useRef<HTMLInputElement>(null);
  const localOnly = isLoopbackInvite(invite.url);
  const healthUrl = new URL('/api/health', invite.url).href;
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
  async function copy(field: HTMLInputElement | null, success: string) {
    if (!field) return;
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(field.value);
      else {
        field.select();
        if (!document.execCommand('copy')) throw new Error();
      }
      setNotice(success);
    } catch {
      field.select();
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
          <p>每个名额限一人使用，请让领取「{invite.name}」名额的成员用自己的设备打开。</p>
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
          <button
            className="secondary"
            onClick={() => copy(link.current, localOnly ? '已复制本机链接，仅供这台电脑使用' : '已复制人员邀请链接')}
            disabled={expired}
          >
            {localOnly ? '复制本机链接' : '复制链接'}
          </button>
          {!expired && (
            <a className="secondary" href={invite.url} target="_blank" rel="noopener noreferrer">
              在新标签页打开
            </a>
          )}
        </div>
        {!expired && (
          <small>同一浏览器的标签页共用一个岗位身份。同时测试两位成员时，请使用两台设备或两个独立浏览器。</small>
        )}
        {!localOnly && (
          <details className="invite-instructions">
            <summary>手机打不开链接？</summary>
            <label>
              手机连接测试地址
              <input readOnly ref={healthLink} value={healthUrl} onFocus={(event) => event.target.select()} />
            </label>
            <button className="text-button" onClick={() => copy(healthLink.current, '已复制连接测试地址')}>
              复制测试地址
            </button>
            <p>在手机浏览器打开测试地址。看到 <code>{'{"ok":true}'}</code> 后，首次加入请打开本人完整的邀请链接。</p>
            <p>若测试地址也打不开，请核对电脑上的服务地址。使用局域网地址时，手机和电脑须连接允许设备互访的同一网络。</p>
          </details>
        )}
        <FormFeedback error message={error} />
        <FormFeedback message={notice} />
      </div>
    </div>
  );
}

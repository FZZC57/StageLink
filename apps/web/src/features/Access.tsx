import { useState } from 'react';
import type { FormEvent } from 'react';
import type { Session } from '@stagelink/contracts';
import { api, errorMessage } from '../api';
import { FormFeedback } from '../components/FormFeedback';

export function Access({
  mode,
  token,
  managerSearch = '',
  sessionEnded = false,
  onSession,
}: {
  mode: 'station' | 'login' | 'register';
  token: string | null;
  managerSearch?: string;
  sessionEnded?: boolean;
  onSession: (session: Session) => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const joining = mode === 'station';
  const registering = mode === 'register';
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const username = String(data.get('username') ?? '').trim();
    if (!joining && !username) {
      setError('请输入用户名。');
      return;
    }
    setPending(true);
    setError('');
    try {
      const session = joining
        ? await api<Session>('/join', { token, name: data.get('name') }, 'station')
        : await api<Session>(registering ? '/register' : '/login', {
            username,
            password: data.get('password'),
          });
      onSession(session);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setPending(false);
    }
  }
  return (
    <main className="access-page">
      <section className="signal-board" aria-label="指令流程">
        <div className="board-label">
          <span className="signal-light" />
          校园活动执行协同
        </div>
        <h1>
          现场指令
          <br />
          与岗位回执<span className="headline-dot">.</span>
        </h1>
        <div className="signal-track" aria-hidden="true">
          <div className="track-rail" />
          <div className="signal-node first">
            <i />
            发布指令
          </div>
          <div className="signal-node second">
            <i />
            人工确认
          </div>
          <div className="signal-node third">
            <i />
            报告完成
          </div>
        </div>
      </section>
      <section className="access-form">
        <h2>{joining ? '加入执行岗位' : registering ? '注册负责人账号' : '负责人登录'}</h2>
        <p className="muted">
          {joining
            ? '每份邀请仅供一人使用。加入后可确认到岗、上报岗位准备情况并接收指令。'
            : registering
              ? '注册后即可创建活动、设置岗位并邀请组员。'
              : '使用负责人账号进入自己的活动工作台。'}
        </p>
        {sessionEnded && (
          <FormFeedback
            error
            message={
              joining
                ? '当前岗位会话已失效，请向负责人索取本人的新邀请链接。'
                : '当前负责人会话已失效，请重新登录。'
            }
          />
        )}
        {joining && token === null ? (
          !sessionEnded && <p>请打开负责人发给本人的邀请链接，或扫描本人二维码。</p>
        ) : (
          <form onSubmit={submit} method="post">
            {!joining && (
              <>
                <div>
                  <label htmlFor="access-username">用户名</label>
                  <input
                    id="access-username"
                    name="username"
                    autoComplete="username"
                    autoCapitalize="none"
                    spellCheck={false}
                    required
                    maxLength={registering ? 80 : 100}
                    aria-describedby={registering ? 'username-hint' : undefined}
                  />
                  {registering && <small id="username-hint">用户名长度为 1–80 个字符。</small>}
                </div>
                <div>
                  <label htmlFor="access-password">密码</label>
                  <input
                    id="access-password"
                    name="password"
                    type="password"
                    required
                    minLength={registering ? 10 : undefined}
                    maxLength={registering ? 200 : 256}
                    autoComplete={registering ? 'new-password' : 'current-password'}
                    aria-describedby={registering ? 'password-hint' : undefined}
                  />
                  {registering && <small id="password-hint">密码长度为 10–200 个字符。</small>}
                </div>
              </>
            )}
            {joining && token && (
              <label>
                姓名或称呼
                <input
                  name="name"
                  required
                  autoComplete="name"
                  maxLength={80}
                  placeholder="填写便于负责人识别的称呼"
                />
              </label>
            )}
            {joining && !token && (
              <p role="alert" className="feedback error">
                链接缺少邀请凭据，请向负责人索取完整链接。
              </p>
            )}
            <button className="primary wide" disabled={pending || (joining && !token)}>
              {pending
                ? '正在提交…'
                : joining
                  ? '加入岗位'
                  : registering
                    ? '注册并进入工作台'
                    : '登录工作台'}
            </button>
            <FormFeedback error message={error} />
          </form>
        )}
        {!joining && (
          <p className="access-switch">
            {registering ? (
              <a href={'/' + managerSearch}>已有账号？直接登录</a>
            ) : (
              <>
                还没有账号？ <a href={'/register' + managerSearch}>注册负责人账号</a>
              </>
            )}
          </p>
        )}
        <div className="access-help">
          {joining ? <a href="/">负责人工作台</a> : <a href="/station">岗位工作台</a>}
        </div>
      </section>
    </main>
  );
}

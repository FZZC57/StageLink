import { useState } from 'react';
import type { FormEvent } from 'react';
import type { Session } from '@stagelink/contracts';
import { api, errorMessage } from '../api';
import { FormFeedback } from '../components/FormFeedback';

export function Access({
  joining,
  token,
  onSession,
}: {
  joining: boolean;
  token: string;
  onSession: (session: Session) => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setPending(true);
    setError('');
    try {
      const session = joining
        ? await api<Session>('/join', { token, name: data.get('name') })
        : await api<Session>('/login', {
            username: data.get('username'),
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
        <h2>{joining ? '加入执行岗位' : '负责人登录'}</h2>
        <p className="muted">
          {joining
            ? '每份邀请仅供一人使用。加入后请确认到岗，并接收岗位任务。'
            : '使用本地负责人账号进入活动工作台。'}
        </p>
        <form onSubmit={submit}>
          {!joining && (
            <>
              <label>
                用户名
                <input name="username" required autoComplete="username" maxLength={100} />
              </label>
              <label>
                密码
                <input
                  name="password"
                  type="password"
                  required
                  maxLength={256}
                  autoComplete="current-password"
                />
              </label>
            </>
          )}
          {joining && (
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
            {pending ? '正在提交…' : joining ? '加入岗位' : '登录工作台'}
          </button>
          <FormFeedback error message={error} />
        </form>
        <div className="access-help">
          {joining ? (
            <a href="/">返回工作台</a>
          ) : (
            '工作人员请打开负责人发给本人的邀请链接，或扫描本人二维码。'
          )}
        </div>
      </section>
    </main>
  );
}

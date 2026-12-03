import { useState } from 'react';
import type { FormEvent } from 'react';
import type { Session } from '@stagelink/contracts';
import { api, errorMessage } from '../api';
import { FormFeedback } from '../components/FormFeedback';
import './access.css';

export function Access({
  mode,
  token,
  managerSearch = '',
  sessionEnded = false,
  hasStationSession = false,
  onSession,
}: {
  mode: 'station' | 'login' | 'register';
  token: string | null;
  managerSearch?: string;
  sessionEnded?: boolean;
  hasStationSession?: boolean;
  onSession: (session: Session) => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [switching, setSwitching] = useState(false);
  const joining = mode === 'station';
  const registering = mode === 'register';
  const showForm = !joining || (token !== null && (!hasStationSession || switching));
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
    <main className="access-screen">
      <section className="access-sheet" aria-labelledby="access-title">
        <header className="access-heading">
          <span className="access-pass" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          <h1 id="access-title">
            {hasStationSession
              ? '岗位入口'
              : joining
                ? '加入执行岗位'
                : registering
                  ? '注册负责人账号'
                  : '负责人登录'}
          </h1>
          <p>
            {hasStationSession
              ? '这个浏览器已登录岗位，可以直接回去查看指令和回执。'
              : joining
                ? token === null
                  ? '请用本人的邀请链接加入。如果已在其他浏览器加入，可回到原浏览器打开岗位工作台。'
                  : '每份邀请仅供一人使用，请填写本人的称呼。'
                : registering
                  ? '注册后即可创建活动、邀请组员。'
                  : '登录后即可管理活动、岗位和现场指令。'}
          </p>
        </header>
        {hasStationSession && (
          <div className="access-fields">
            <a className="primary wide" href="/station">
              返回我的岗位
            </a>
            {token && !switching && (
              <button className="text-button" onClick={() => setSwitching(true)}>
                改用这份邀请
              </button>
            )}
          </div>
        )}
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
        {showForm && (
          <form className="access-fields" onSubmit={submit} method="post">
            {switching && (
              <p className="access-hints">成功加入后，此浏览器将切换到这份邀请对应的成员身份。</p>
            )}
            {!joining && (
              <div className="access-field-group">
                <div className="access-field">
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
                </div>
                <div className="access-field">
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
                </div>
              </div>
            )}
            {registering && (
              <p className="access-hints">
                <span id="username-hint">用户名最多 80 个字符，</span>
                <span id="password-hint">密码 10–200 个字符。</span>
              </p>
            )}
            {joining && token && (
              <div className="access-field-group">
                <div className="access-field">
                  <label htmlFor="access-name">姓名或称呼</label>
                  <input id="access-name" name="name" required autoComplete="name" maxLength={80} />
                </div>
              </div>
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
                  ? switching
                    ? '确认切换并加入'
                    : '加入岗位'
                  : registering
                    ? '注册并进入工作台'
                    : '登录工作台'}
            </button>
            <FormFeedback error message={error} />
          </form>
        )}
        {!joining && (
          <p className="access-alternative">
            {registering ? (
              <a href={'/' + managerSearch}>已有账号？直接登录</a>
            ) : (
              <>
                还没有账号？ <a href={'/register' + managerSearch}>注册负责人账号</a>
              </>
            )}
          </p>
        )}
      </section>
      <p className="access-other-role">
        {joining ? '负责组织活动？' : '已通过邀请加入？'}
        <a href={joining ? '/' : '/station'}>{joining ? '负责人工作台' : '岗位工作台'}</a>
      </p>
    </main>
  );
}

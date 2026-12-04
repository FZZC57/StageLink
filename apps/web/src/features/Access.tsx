import { useState } from 'react';
import type { FormEvent } from 'react';
import {
  MAX_REGISTRATION_CODE_LENGTH,
  REGISTRATION_CODE_REQUIRED,
  type Session,
} from '@stagelink/contracts';
import { api, ApiError, errorMessage } from '../api';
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
  const [invalidInvite, setInvalidInvite] = useState(false);
  const [codeRequired, setCodeRequired] = useState(false);
  const joining = mode === 'station';
  const registering = mode === 'register';
  const showForm = !joining || (Boolean(token) && !invalidInvite && (!hasStationSession || switching));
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
            ...(registering && codeRequired && { registrationCode: data.get('registrationCode') }),
          });
      onSession(session);
    } catch (cause) {
      if (joining && cause instanceof ApiError && cause.code === 'INVALID_INVITE') {
        setInvalidInvite(true);
      } else {
        if (registering && cause instanceof ApiError && cause.code === REGISTRATION_CODE_REQUIRED) {
          setCodeRequired(true);
        }
        setError(errorMessage(cause));
      }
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
              ? '这个浏览器已登录岗位。返回后将保留本人的到岗和回执记录。'
              : joining
                ? invalidInvite
                  ? '已加入的成员可以用原浏览器打开岗位工作台。换设备或首次加入时，请负责人补发本人原名额的邀请。'
                  : token
                    ? '每份邀请仅供一人使用，请填写本人的称呼。'
                    : '请打开本人的完整邀请链接。如果已在其他浏览器加入，可回到原浏览器打开岗位工作台。'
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
            {token && !switching && !invalidInvite && (
              <button className="text-button" onClick={() => setSwitching(true)}>
                改用这份邀请
              </button>
            )}
          </div>
        )}
        {joining && token === '' && (
          <FormFeedback error message="链接缺少邀请凭据，请向负责人索取完整链接。" />
        )}
        {invalidInvite && (
          <FormFeedback error message="链接已失效或已使用。请使用负责人最新发送给你的邀请。" />
        )}
        {sessionEnded && (
          <FormFeedback
            error
            message={
              joining
                ? '当前岗位会话已失效。如需继续值岗，请联系负责人确认名额。'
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
                {registering && codeRequired && (
                  <div className="access-field">
                    <label htmlFor="registration-code">负责人注册码</label>
                    <input
                      id="registration-code"
                      name="registrationCode"
                      type="password"
                      autoComplete="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      maxLength={MAX_REGISTRATION_CODE_LENGTH}
                      autoFocus
                      required
                    />
                  </div>
                )}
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
                  <input
                    id="access-name"
                    name="name"
                    required
                    autoComplete="name"
                    maxLength={80}
                    aria-describedby="access-name-hint"
                  />
                </div>
              </div>
            )}
            {joining && (
              <p className="access-hints" id="access-name-hint">
                本人换设备时，请填写首次加入时的称呼。接班人员请使用负责人为你生成的新邀请。
              </p>
            )}
            <button className="primary wide" disabled={pending}>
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

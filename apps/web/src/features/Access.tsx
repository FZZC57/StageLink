import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import {
  MAX_REGISTRATION_CODE_LENGTH,
  REGISTRATION_CODE_REQUIRED,
  type InvitationPreview,
  type Session,
} from '@stagelink/contracts';
import { api, ApiError, errorMessage } from '../api';
import { FormFeedback } from '../components/FormFeedback';
import './access.css';

interface AccessProps {
  mode: 'station' | 'login' | 'register';
  token: string | null;
  managerSearch?: string;
  sessionEnded?: boolean;
  hasStationSession?: boolean;
  onSession: (session: Session) => void;
}

function AccessSheet({
  title,
  description,
  station,
  children,
}: {
  title: string;
  description?: string;
  station?: boolean;
  children: ReactNode;
}) {
  return (
    <main className="access-screen">
      <section className="access-sheet" aria-labelledby="access-title">
        <header className="access-heading">
          <span className="access-pass" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          <h1 id="access-title">{title}</h1>
          {description && <p>{description}</p>}
        </header>
        {children}
      </section>
      <p className="access-other-role">
        {station ? '负责组织活动？' : '已通过邀请加入？'}
        <a href={station ? '/' : '/station'}>{station ? '负责人工作台' : '岗位工作台'}</a>
      </p>
    </main>
  );
}

function StationAccess({ token, onSession, sessionEnded, hasStationSession }: AccessProps) {
  const [preview, setPreview] = useState<InvitationPreview | null>(null);
  const [previewError, setPreviewError] = useState('');
  const [revision, setRevision] = useState(0);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!token) return;
    let active = true;
    api<InvitationPreview>('/join/preview', { token }, 'station').then(
      (result) => {
        if (active) setPreview(result);
      },
      (cause) => {
        if (active) setPreviewError(errorMessage(cause));
      },
    );
    return () => {
      active = false;
    };
  }, [token, revision]);
  const current = preview?.current;
  const invitation = preview?.invitation;
  function recheck() {
    setPreview(null);
    setPreviewError('');
    setRevision((value) => value + 1);
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (invitation?.state !== 'available' || pending) return;
    const name = new FormData(event.currentTarget).get('name');
    setError('');
    setPending(true);
    try {
      const session = await api<Session>(
        '/join',
        { token, name, expectedActorId: current?.actorId ?? null },
        'station',
      );
      onSession(session);
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === 'INVALID_INVITE') {
        recheck();
      } else {
        setError(errorMessage(cause));
        if (cause instanceof ApiError && cause.code === 'STATION_SESSION_CHANGED') recheck();
      }
    } finally {
      setPending(false);
    }
  }
  const title =
    invitation?.state === 'available'
      ? (invitation.purpose === 'recover' ? '恢复' : '加入') + invitation.stationName
      : invitation?.state === 'current'
        ? '返回岗位'
        : '加入执行岗位';
  const description =
    invitation?.state === 'available'
      ? invitation.activityName + ' · 工作人员邀请'
      : invitation?.state === 'current'
        ? '你已在这个浏览器加入此岗位。'
        : undefined;
  return (
    <AccessSheet title={title} description={description} station>
      {token && !preview && !previewError && <p role="status">正在核对邀请…</p>}
      {previewError && (
        <div className="access-fields">
          <FormFeedback error message={previewError} />
          <button className="secondary" onClick={recheck}>
            重新核对邀请
          </button>
        </div>
      )}
      {invitation?.state === 'available' && (
        <form className="access-fields" onSubmit={submit} method="post">
          {current && (
            <p className="access-identity">
              此浏览器已登录「{current.memberName}」（{current.stationName}）。填写本次受邀人的姓名并确认后，
              此浏览器的岗位页面将切换身份。两人的名额、到岗和回执分别保留。
            </p>
          )}
          <div className="access-field-group">
            <div className="access-field">
              <label htmlFor="access-name">姓名或称呼</label>
              <input
                id="access-name"
                name="name"
                required
                maxLength={80}
                autoComplete={current ? 'off' : 'name'}
                aria-describedby="access-name-hint"
              />
            </div>
          </div>
          <p className="access-hints" id="access-name-hint">
            {invitation.purpose === 'recover'
              ? '这是本人换设备用的链接。请填写首次加入时的称呼，以恢复原有记录。'
              : '请填写本次受邀工作人员的称呼。每份邀请对应一个人员名额。'}
          </p>
          <button className="primary wide" disabled={pending}>
            {pending ? '正在加入…' : current ? '确认切换并加入' : '加入岗位'}
          </button>
        </form>
      )}
      {invitation?.state === 'unavailable' && (
        <FormFeedback
          error
          message="链接已失效或已使用。新成员请使用自己的未用邀请，换设备请负责人补发本人原名额的邀请。"
        />
      )}
      {!token && (
        <FormFeedback
          error={token === '' || sessionEnded}
          message={
            token === ''
              ? '链接缺少邀请凭据，请向负责人索取完整链接。'
              : sessionEnded
                ? '当前岗位会话已失效。如需继续值岗，请联系负责人确认名额。'
                : '请打开本人的完整邀请链接。如果已在其他浏览器加入，可回到原浏览器打开岗位工作台。'
          }
        />
      )}
      <FormFeedback error message={error} />
      {current && invitation?.state === 'current' && (
        <p className="access-fields">
          <a href="/station" className="primary wide">
            以「{current.memberName}」返回{current.stationName}
          </a>
        </p>
      )}
      {!token && hasStationSession && (
        <p className="access-alternative">
          <a href="/station">返回当前已登录岗位</a>
        </p>
      )}
    </AccessSheet>
  );
}

export function Access(props: AccessProps) {
  return props.mode === 'station' ? <StationAccess {...props} /> : <ManagerAccess {...props} />;
}

function ManagerAccess({ mode, managerSearch = '', sessionEnded = false, onSession }: AccessProps) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [codeRequired, setCodeRequired] = useState(false);
  const registering = mode === 'register';
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const username = String(data.get('username') ?? '').trim();
    if (!username) {
      setError('请输入用户名。');
      return;
    }
    setPending(true);
    setError('');
    try {
      const session = await api<Session>(registering ? '/register' : '/login', {
        username,
        password: data.get('password'),
        ...(registering && codeRequired && { registrationCode: data.get('registrationCode') }),
      });
      onSession(session);
    } catch (cause) {
      if (registering && cause instanceof ApiError && cause.code === REGISTRATION_CODE_REQUIRED) {
        setCodeRequired(true);
      }
      setError(errorMessage(cause));
    } finally {
      setPending(false);
    }
  }
  return (
    <AccessSheet
      title={registering ? '注册负责人账号' : '负责人登录'}
      description={
        registering ? '创建活动后，可为现场工作人员分配岗位。' : '安排工作人员到岗，向各岗位发布指令并查看回执。'
      }
    >
      {sessionEnded && <FormFeedback error message="当前负责人会话已失效，请重新登录。" />}
      <form className="access-fields" onSubmit={submit} method="post">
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
        {registering && (
          <p className="access-hints">
            <span id="username-hint">用户名最多 80 个字符，</span>
            <span id="password-hint">密码 10–200 个字符。</span>
          </p>
        )}
        <button className="primary wide" disabled={pending}>
          {pending ? '正在提交…' : registering ? '注册并进入工作台' : '登录工作台'}
        </button>
        <FormFeedback error message={error} />
      </form>
      <p className="access-alternative">
        {registering ? (
          <a href={'/' + managerSearch}>已有账号？直接登录</a>
        ) : (
          <>
            还没有账号？ <a href={'/register' + managerSearch}>注册负责人账号</a>
          </>
        )}
      </p>
    </AccessSheet>
  );
}

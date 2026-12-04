import { clientMessageSchema, resultSchema, serverMessageSchema } from '@stagelink/contracts';
import type { Operation, OperationResult, Session, Snapshot } from '@stagelink/contracts';
import { api, ApiError } from '../api';
import { dateTime } from '../components/format';

type Phase = 'connecting' | 'syncing' | 'live' | 'offline' | 'unauthorized' | 'forbidden';
type ActionInput = Operation extends infer O
  ? O extends Operation
    ? Pick<O, 'type' | 'payload'>
    : never
  : never;

export type RoomState = {
  phase: Phase;
  snapshot: Snapshot | null;
  action: 'idle' | 'sending' | 'unknown';
  feedback: string;
  feedbackTarget?: 'deadline';
  failed: boolean;
  publishedId: string | null;
};

export const phaseLabel: Record<Phase, string> = {
  connecting: '正在连接',
  syncing: '正在同步',
  live: '已连接',
  offline: '连接中断 · 状态可能过时',
  unauthorized: '会话已失效',
  forbidden: '无法访问此活动',
};

function requestId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join(
    '-',
  );
}

function actionLabel(operation: Operation) {
  if (operation.type === 'publish') return '发布「' + operation.payload.text + '」';
  const labels = {
    ready: '上报准备状态',
    arrive: '确认到岗',
    ack: '确认收到指令',
    complete: '报告完成',
    reportIssue: '报告困难',
    resume: '恢复执行',
  };
  return labels[operation.type];
}

export class RoomConnection {
  private state: RoomState = {
    phase: 'connecting',
    snapshot: null,
    action: 'idle',
    feedback: '',
    failed: false,
    publishedId: null,
  };
  private pending: Operation | null = null;
  private listeners = new Set<() => void>();
  private socket: WebSocket | null = null;
  private retryTimer?: number;
  private responseTimer?: number;
  private syncTimer?: number;
  private serverTimeOffset: number | null = null;
  private retries = 0;
  private active = false;
  private checking = false;
  private checked = false;
  private probingAccess = false;
  private readonly storageKey: string;

  constructor(
    private readonly activityId: string,
    private readonly session: Session,
  ) {
    this.storageKey = ['stagelink', 'unverified', session.actorId, activityId].join(':');
    try {
      const stored = sessionStorage.getItem(this.storageKey);
      if (!stored) return;
      const message = clientMessageSchema.safeParse(JSON.parse(stored));
      if (message.success && 'requestId' in message.data && message.data.activityId === activityId) {
        this.pending = message.data;
        this.markUnknown();
      }
    } catch {
      /* Restricted browsers can still retry while this page stays open. */
    }
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  read = () => this.state;

  clearDeadlineFeedback = () => {
    if (this.state.feedbackTarget === 'deadline') this.update({ feedback: '', failed: false });
  };

  getServerTime = () =>
    this.serverTimeOffset === null ? null : Math.floor(this.serverTimeOffset + performance.now());

  private update(change: Partial<RoomState>) {
    this.state = { ...this.state, ...change };
    if (change.feedback !== undefined) this.state.feedbackTarget = change.feedbackTarget;
    for (const listener of this.listeners) listener();
  }

  start() {
    this.active = true;
    window.addEventListener('online', this.resume);
    window.addEventListener('offline', this.onOffline);
    window.addEventListener('pageshow', this.resume);
    document.addEventListener('visibilitychange', this.onVisibility);
    this.connect();
  }

  stop() {
    this.active = false;
    window.clearTimeout(this.retryTimer);
    window.clearTimeout(this.responseTimer);
    window.clearTimeout(this.syncTimer);
    window.removeEventListener('online', this.resume);
    window.removeEventListener('offline', this.onOffline);
    window.removeEventListener('pageshow', this.resume);
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.socket?.close();
    this.socket = null;
  }

  private onVisibility = () => {
    if (document.visibilityState === 'visible') this.resume();
  };

  private onOffline = () => {
    if (this.state.phase === 'unauthorized' || this.state.phase === 'forbidden') return;
    window.clearTimeout(this.retryTimer);
    window.clearTimeout(this.responseTimer);
    window.clearTimeout(this.syncTimer);
    const stale = this.socket;
    this.socket = null;
    stale?.close();
    this.update({ phase: 'offline' });
    this.markUnknown();
  };

  resume = () => {
    if (
      !this.active ||
      !navigator.onLine ||
      this.state.phase === 'forbidden' ||
      this.socket?.readyState === WebSocket.CONNECTING
    )
      return;
    // 唤醒时旧连接可能积压休眠前的快照。换一条连接后，只采纳新订阅的数据。
    const stale = this.socket;
    this.socket = null;
    stale?.close();
    this.update({ phase: 'syncing' });
    window.clearTimeout(this.responseTimer);
    if (this.pending) this.markUnknown();
    this.connect();
  };

  private awaitSnapshot(socket: WebSocket) {
    window.clearTimeout(this.syncTimer);
    this.syncTimer = window.setTimeout(() => {
      if (this.socket === socket) socket.close();
    }, 10000);
  }

  private async checkAccessAfterHandshakeFailure() {
    // 浏览器只暴露握手失败，HTTP 接口可区分会话失效、无权进入和临时断网。
    if (this.probingAccess) return;
    this.probingAccess = true;
    try {
      await api(
        '/activities/' + encodeURIComponent(this.activityId) + '/snapshot',
        undefined,
        this.session.role,
      );
    } catch (cause) {
      if (!this.active || !(cause instanceof ApiError) || this.state.phase === 'live') return;
      if (cause.status !== 401 && cause.status !== 403) return;
      window.clearTimeout(this.retryTimer);
      const socket = this.socket;
      this.socket = null;
      socket?.close();
      this.update({ phase: cause.status === 401 ? 'unauthorized' : 'forbidden', snapshot: null });
    } finally {
      this.probingAccess = false;
    }
  }

  private connect() {
    window.clearTimeout(this.retryTimer);
    if (!this.active) return;
    if (!navigator.onLine) {
      this.onOffline();
      return;
    }
    this.update({ phase: this.state.snapshot ? 'syncing' : 'connecting' });
    const url = new URL('/ws', window.location.href);
    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    url.searchParams.set('activityId', this.activityId);
    url.searchParams.set('role', this.session.role);
    const socket = new WebSocket(url);
    let opened = false;
    this.socket = socket;
    this.awaitSnapshot(socket);
    socket.onopen = () => {
      opened = true;
      if (this.socket === socket) this.update({ phase: 'syncing' });
    };
    socket.onmessage = ({ data }) => {
      if (this.socket !== socket) return;
      try {
        const message = serverMessageSchema.parse(JSON.parse(data));
        if (message.type === 'snapshot') {
          const { snapshot } = message;
          if (snapshot.activity.id !== this.activityId) {
            socket.close();
            return;
          }
          if (this.state.snapshot && snapshot.throughSeq < this.state.snapshot.throughSeq) return;
          this.serverTimeOffset =
            message.serverTime === undefined ? null : message.serverTime - performance.now();
          window.clearTimeout(this.syncTimer);
          this.retries = 0;
          this.update({ phase: 'live', snapshot });
          if (this.state.action === 'unknown' && !this.checked) void this.verifyResult();
        } else if (message.type === 'event') {
          if (message.event.activityId !== this.activityId) {
            socket.close();
            return;
          }
          if (message.event.seq > (this.state.snapshot?.throughSeq ?? -1)) this.awaitSnapshot(socket);
        } else if (message.type === 'result' && message.requestId === this.pending?.requestId) {
          this.resolve(message);
        }
      } catch {
        socket.close();
      }
    };
    socket.onclose = (event) => {
      if (!this.active || this.socket !== socket) return;
      this.socket = null;
      window.clearTimeout(this.syncTimer);
      window.clearTimeout(this.responseTimer);
      const unauthorized = event.code === 4401 || event.code === 4403 || event.code === 1008;
      this.update({ phase: unauthorized ? 'unauthorized' : 'offline' });
      if (this.pending) this.markUnknown();
      if (!unauthorized) {
        const backoff = Math.min(15000, 500 * 2 ** this.retries++);
        this.retryTimer = window.setTimeout(() => this.connect(), backoff * (0.8 + Math.random() * 0.4));
        if (!opened) void this.checkAccessAfterHandshakeFailure();
      }
    };
  }

  send = (input: ActionInput) => {
    if (this.pending || this.state.phase !== 'live') return;
    if (this.socket?.readyState !== WebSocket.OPEN) {
      this.update({ failed: true, feedback: '连接已中断，本次操作尚未发送。' });
      this.resume();
      return;
    }
    const parsed = clientMessageSchema.safeParse({
      ...input,
      protocolVersion: 1,
      requestId: requestId(),
      activityId: this.activityId,
    });
    if (!parsed.success || !('requestId' in parsed.data)) {
      this.update({ failed: true, feedback: '请检查指令内容、岗位或截止时间。' });
      return;
    }
    this.pending = parsed.data;
    this.persist();
    this.retry();
    return parsed.data.requestId;
  };

  retry = () => {
    if (
      !this.pending ||
      this.state.phase !== 'live' ||
      this.socket?.readyState !== WebSocket.OPEN ||
      this.state.action === 'sending'
    )
      return;
    try {
      this.socket.send(JSON.stringify(this.pending));
      this.update({ action: 'sending', feedback: '正在提交…', failed: false });
      window.clearTimeout(this.responseTimer);
      this.responseTimer = window.setTimeout(() => this.markUnknown(), 8000);
    } catch {
      this.markUnknown();
    }
  };

  private markUnknown() {
    if (!this.pending) return;
    this.checked = false;
    this.update({
      action: 'unknown',
      feedback: actionLabel(this.pending) + '的结果待核实。',
      failed: true,
    });
    if (this.state.phase === 'live') void this.verifyResult();
  }

  private resolve(result: OperationResult) {
    if (!this.pending || this.pending.requestId !== result.requestId) return;
    const published = this.pending.type === 'publish' && result.ok;
    const lateDeadline =
      this.pending.type === 'publish' && !result.ok && result.code === 'DEADLINE_PASSED'
        ? this.pending.payload.ackDeadline
        : null;
    window.clearTimeout(this.responseTimer);
    this.pending = null;
    this.persist();
    this.update({
      action: 'idle',
      feedback:
        lateDeadline != null
          ? `所选接单截止时间（${dateTime(lateDeadline)}）在服务器收到指令时已到。请选择更晚的时刻。`
          : result.ok
            ? '操作已保存'
            : result.message || '操作未成功',
      feedbackTarget: lateDeadline != null ? 'deadline' : undefined,
      failed: !result.ok,
      publishedId: published ? result.requestId : this.state.publishedId,
    });
  }

  verifyResult = async () => {
    const operation = this.pending;
    if (this.checking || !operation || this.state.phase !== 'live') return;
    this.checking = true;
    this.checked = true;
    try {
      const response = await api<unknown>(
        '/activities/' + this.activityId + '/requests/' + operation.requestId,
        undefined,
        this.session.role,
      );
      const result = resultSchema.parse(response);
      if (this.active && result.requestId === operation.requestId) this.resolve(result);
    } catch (error) {
      if (this.active && this.pending === operation && this.state.action === 'unknown') {
        const name = actionLabel(operation);
        const status =
          error instanceof ApiError && error.status === 404
            ? '暂未查到提交记录。请查看当前状态，再决定是否用原请求重试。'
            : '结果查询暂时失败，请恢复连接后再次核实。';
        this.update({ feedback: name + '：' + status });
      }
    } finally {
      this.checking = false;
    }
  };

  stopRetrying = () => {
    if (this.state.action !== 'unknown') return;
    this.pending = null;
    this.persist();
    this.update({ action: 'idle', failed: false, feedback: '已停止重试。现场进展请以执行记录为准。' });
  };

  private persist() {
    try {
      if (this.pending) sessionStorage.setItem(this.storageKey, JSON.stringify(this.pending));
      else sessionStorage.removeItem(this.storageKey);
    } catch {
      /* The in-memory copy still supports a manual retry. */
    }
  }
}

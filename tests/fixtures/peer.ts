import { randomUUID } from 'node:crypto';
import { WebSocket } from 'ws';
import { serverMessageSchema, type Snapshot, type BusinessEvent } from '@stagelink/contracts';
import type { TestService } from './service.js';

type Payload = Record<string, unknown>;
export type Frame = {
  type: string;
  requestId?: string;
  ok?: boolean;
  code?: string;
  commandId?: string;
  event?: BusinessEvent;
  snapshot?: Snapshot;
};

export class Peer {
  readonly socket: WebSocket;
  readonly frames: Frame[] = [];
  private readonly listeners = new Set<() => void>();
  private constructor(
    readonly activityId: string,
    url: string,
    origin: string,
    cookie: string,
  ) {
    this.socket = new WebSocket(url, { origin, headers: { cookie } });
    this.socket.on('error', (error) => {
      this.lastError = error;
    });
    this.socket.on('message', (raw) => {
      const frame = serverMessageSchema.parse(JSON.parse(raw.toString()));
      this.frames.push(frame);
      for (const listener of this.listeners) listener();
    });
  }

  private lastError?: Error;

  static async connect(service: Pick<TestService, 'origin'>, activityId: string, cookie: string) {
    const url =
      service.origin.replace(/^http/, 'ws') + '/ws?activityId=' + encodeURIComponent(activityId);
    const peer = new Peer(activityId, url, service.origin, cookie);
    try {
      await peer.wait((frame) => frame.type === 'snapshot');
    } catch (error) {
      peer.socket.terminate();
      throw error;
    }
    return peer;
  }

  wait(predicate: (frame: Frame) => boolean, since = 0) {
    return new Promise<Frame>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.listeners.delete(check);
        reject(
          this.lastError ??
            new Error(
              '等待 WebSocket 消息超时；最近帧：' +
                this.frames
                  .slice(-5)
                  .map((frame) => frame.type)
                  .join(', '),
            ),
        );
      }, 4000);
      const check = () => {
        const frame = this.frames.slice(since).find(predicate);
        if (!frame) return;
        clearTimeout(timeout);
        this.listeners.delete(check);
        resolve(frame);
      };
      this.listeners.add(check);
      check();
    });
  }

  message(
    type: string,
    payload: Payload,
    requestId: string = randomUUID(),
    activityId = this.activityId,
  ) {
    return { protocolVersion: 1, type, requestId, activityId, payload };
  }

  async submit(message: ReturnType<Peer['message']>) {
    const since = this.frames.length;
    this.socket.send(JSON.stringify(message));
    return this.wait((frame) => frame.type === 'result' && frame.requestId === message.requestId, since);
  }

  async snapshot() {
    const since = this.frames.length;
    this.socket.send(JSON.stringify({ type: 'sync' }));
    const frame = await this.wait((frame) => frame.type === 'snapshot', since);
    return frame.snapshot!;
  }

  async close() {
    if (this.socket.readyState === WebSocket.CLOSED) return;
    const closed = new Promise<void>((resolve) => this.socket.once('close', () => resolve()));
    this.socket.terminate();
    await closed;
  }
}

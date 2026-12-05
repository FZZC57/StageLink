import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { WebSocket } from 'ws';
import {
  clientMessageSchema,
  type BusinessEvent,
  type Session,
  type ServerMessage,
} from '@stagelink/contracts';
import type { Config } from '../config.js';
import type { Store } from '../persistence/store.js';
import { applyOperation, expirePending } from '../domain/commands.js';
import { DomainError, forbidden } from '../domain/errors.js';
import { resolveSession } from '../modules/auth.js';
import { commandVisibleToMemberSql, requireActivity, snapshot } from '../modules/activities.js';
import { VoiceRooms } from './voice.js';

interface Peer {
  socket: WebSocket;
  hash: string;
  session: Session;
  activityId: string;
  lastPong: number;
}

export class Hub {
  private peers = new Set<Peer>();
  private timers: NodeJS.Timeout[] = [];
  private voice: VoiceRooms;
  constructor(
    private db: Store,
    private config: Config,
    private now: () => number,
  ) {
    this.voice = new VoiceRooms(db, config, now);
  }

  online(activityId: string) {
    return [
      ...new Set(
        [...this.peers]
          .filter((p) => p.activityId === activityId && p.socket.readyState === 1)
          .flatMap((p) => (p.session.stationId ? [p.session.stationId] : [])),
      ),
    ];
  }

  private send(peer: Peer, frame: ServerMessage) {
    if (peer.socket.readyState !== 1) return;
    if (peer.socket.bufferedAmount > 512 * 1024) {
      peer.socket.close(1013, 'sync required');
      return;
    }
    try {
      peer.socket.send(JSON.stringify(frame), (err) => {
        if (err) peer.socket.terminate();
      });
    } catch {
      peer.socket.terminate();
    }
  }

  private active(peer: Peer) {
    try {
      resolveSession(this.db, peer.hash, this.now());
      return true;
    } catch {
      peer.socket.close(1008, 'session expired');
      return false;
    }
  }

  invalidateSessions() {
    this.voice.invalidateSessions();
    for (const peer of this.peers) this.active(peer);
  }

  closeStation(stationId: string) {
    this.voice.closeStation(stationId);
    for (const peer of this.peers) {
      if (peer.session.stationId === stationId) peer.socket.close(1008, 'station removed');
    }
  }

  private refresh(peer: Peer) {
    if (!this.active(peer)) return;
    try {
      const state = snapshot(this.db, peer.activityId, peer.session, this.online(peer.activityId));
      this.send(peer, { type: 'snapshot', snapshot: state, serverTime: this.now() });
    } catch {
      peer.socket.close(1011, 'sync required');
    }
  }

  publish(events: BusinessEvent[]) {
    if (!events.length) return;
    for (const peer of this.peers) {
      const visible = events.filter((event) => {
        if (event.activityId !== peer.activityId) return false;
        if (peer.session.role === 'manager') return true;
        if (peer.session.stationId !== event.payload.stationId) return false;
        return !event.payload.commandId || Boolean(this.db.one(
          'SELECT 1 WHERE ' + commandVisibleToMemberSql('?'), event.payload.commandId, peer.session.actorId,
        ));
      });
      if (!visible.length || !this.active(peer)) continue;
      for (const event of visible) this.send(peer, { type: 'event', event });
      this.refresh(peer);
    }
  }

  expire(activityId?: string) {
    this.publish(expirePending(this.db, this.now(), activityId));
  }

  private presence(station: Peer) {
    for (const peer of this.peers) {
      if (peer === station || peer.activityId !== station.activityId) continue;
      if (peer.session.role === 'manager' || peer.session.stationId === station.session.stationId)
        this.refresh(peer);
    }
  }

  private connect(socket: WebSocket, credentials: Pick<Peer, 'hash' | 'session'>, activityId: string) {
    const peer: Peer = {
      socket,
      ...credentials,
      activityId,
      lastPong: Date.now(),
    };
    // Snapshot reads and subscription installation run in one turn of this single-process server.
    this.expire(activityId);
    this.peers.add(peer);
    socket.on('error', () => socket.terminate());
    socket.on('pong', () => {
      peer.lastPong = Date.now();
    });
    socket.once('close', () => {
      this.peers.delete(peer);
      if (peer.session.stationId) this.presence(peer);
    });
    socket.on('message', (raw, binary) => {
      if (binary) {
        socket.close(1003, 'text frames only');
        return;
      }
      if (!this.active(peer)) return;
      let requestId = '';
      try {
        let decoded: unknown;
        try {
          decoded = JSON.parse(raw.toString());
        } catch {
          throw new DomainError('INVALID_MESSAGE', '无效的 JSON');
        }
        const parsed = clientMessageSchema.safeParse(decoded);
        if (!parsed.success) throw new DomainError('INVALID_MESSAGE', '消息不符合协议');
        const message = parsed.data;
        if (message.type === 'sync') {
          this.expire(activityId);
          this.refresh(peer);
          return;
        }
        requestId = message.requestId;
        if (message.activityId !== activityId) throw forbidden();
        const { result, events } = applyOperation(this.db, message, peer.session, this.now);
        this.publish(events);
        this.send(peer, { type: 'result', requestId, ...result });
      } catch (error) {
        if (!requestId) {
          socket.close(1008, 'invalid message');
          return;
        }
        if (error instanceof DomainError)
          this.send(peer, {
            type: 'result',
            requestId,
            ok: false,
            code: error.code,
            message: error.message,
          });
        else socket.close(1011, 'sync required');
      }
    });
    this.refresh(peer);
    if (peer.session.stationId) this.presence(peer);
  }

  install(app: FastifyInstance, credentials: (req: FastifyRequest) => Pick<Peer, 'hash' | 'session'>) {
    this.voice.install(app, credentials);
    app.get<{ Querystring: { activityId?: string } }>(
      '/ws',
      {
        websocket: true,
        preValidation: async (req) => {
          if (!this.config.allowedOrigins.includes(req.headers.origin ?? '')) throw forbidden();
          const { session } = credentials(req);
          requireActivity(this.db, session, req.query.activityId ?? '');
        },
      },
      (socket, req) => {
        try {
          const { hash, session } = credentials(req);
          this.connect(socket, { hash, session }, req.query.activityId!);
        } catch {
          socket.close(1008, 'session expired');
        }
      },
    );

    this.timers.push(
      setInterval(() => {
        this.voice.heartbeat();
        for (const peer of this.peers) {
          if (Date.now() - peer.lastPong >= this.config.heartbeatTimeoutMs) peer.socket.terminate();
          else if (peer.socket.readyState === 1 && this.active(peer)) peer.socket.ping();
        }
      }, this.config.heartbeatMs),
    );
    this.timers.push(
      setInterval(() => {
        this.expire();
        this.voice.expireTurns();
      }, 1000),
    );
    this.timers.push(
      setInterval(() => {
        this.expire();
        for (const peer of this.peers) this.refresh(peer);
      }, this.config.syncIntervalMs),
    );
    this.timers.forEach((t) => t.unref());
    app.addHook('preClose', async () => {
      this.voice.close();
      for (const timer of this.timers) clearInterval(timer);
      const closing = [...this.peers];
      this.peers.clear();
      closing.forEach((peer) => peer.socket.terminate());
    });
  }
}

import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { WebSocket } from 'ws';
import {
  VOICE_FRAME_SAMPLES,
  voiceClientMessageSchema,
  type Session,
  type VoiceServerMessage,
} from '@stagelink/contracts';
import type { Config } from '../config.js';
import { forbidden, unauthorized } from '../domain/errors.js';
import { requireActivity, requireStation } from '../modules/activities.js';
import { findSession } from '../modules/auth.js';
import type { Store } from '../persistence/store.js';

const frameBytes = VOICE_FRAME_SAMPLES * 2;
const maxTurnMs = 30_000;
const maxSilenceMs = 3_000;

interface Listener {
  socket: WebSocket;
  participant: string;
  name: string;
  hash: string;
  expiresAt: number;
  lastPong: number;
}

interface Channel {
  listeners: Set<Listener>;
  speaker: Listener | null;
  startedAt: number;
  lastAudio: number;
}

function participantCount(channel: Channel) {
  return new Set(Array.from(channel.listeners, (peer) => peer.participant)).size;
}

export class VoiceRooms {
  private channels = new Map<string, Channel>();

  constructor(
    private db: Store,
    private config: Config,
    private now: () => number,
  ) {}

  private send(peer: Listener, data: string | Buffer) {
    if (peer.socket.readyState !== 1) return;
    if (peer.expiresAt <= this.now()) {
      peer.socket.close(1008, 'session expired');
      return;
    }
    if (peer.socket.bufferedAmount > frameBytes * 12) {
      peer.socket.close(1013, 'voice delayed');
      return;
    }
    peer.socket.send(data, (error) => {
      if (error) peer.socket.terminate();
    });
  }

  private notify(channel: Channel, listeners = participantCount(channel)) {
    for (const peer of channel.listeners) {
      const state: VoiceServerMessage = {
        type: 'state',
        listeners,
        speaker: channel.speaker?.name ?? null,
        selfSpeaking: channel.speaker === peer,
      };
      this.send(peer, JSON.stringify(state));
    }
  }

  private endTurn(channel: Channel, reason?: string) {
    if (reason && channel.speaker) {
      this.send(channel.speaker, JSON.stringify({ type: 'error', message: reason }));
    }
    channel.speaker = null;
    this.notify(channel);
  }

  private leave(stationId: string, channel: Channel, peer: Listener) {
    if (!channel.listeners.delete(peer)) return;
    const remaining = participantCount(channel);
    if (channel.speaker === peer || remaining < 2) channel.speaker = null;
    if (remaining === 0) this.channels.delete(stationId);
    else this.notify(channel, remaining);
  }

  private expireTurn(channel: Channel, time: number) {
    if (
      channel.speaker &&
      (time - channel.startedAt >= maxTurnMs || time - channel.lastAudio >= maxSilenceMs)
    ) {
      this.endTurn(channel, '本次发言已结束，可重新按下说话。');
    }
  }

  expireTurns() {
    for (const channel of this.channels.values()) this.expireTurn(channel, Date.now());
  }

  invalidateSessions() {
    for (const [stationId, channel] of this.channels) {
      for (const peer of channel.listeners) {
        if (!findSession(this.db, peer.hash, this.now())) {
          peer.socket.close(1008, 'session expired');
          this.leave(stationId, channel, peer);
        }
      }
    }
  }

  heartbeat() {
    const time = Date.now();
    for (const channel of this.channels.values()) {
      for (const peer of channel.listeners) {
        if (time - peer.lastPong >= this.config.heartbeatTimeoutMs) peer.socket.terminate();
        else if (peer.expiresAt <= this.now()) peer.socket.close(1008, 'session expired');
        else if (peer.socket.readyState === 1) peer.socket.ping();
      }
    }
  }

  close() {
    for (const channel of this.channels.values()) {
      for (const peer of channel.listeners) peer.socket.terminate();
    }
    this.channels.clear();
  }

  closeStation(stationId: string) {
    const channel = this.channels.get(stationId);
    if (!channel) return;
    this.channels.delete(stationId);
    for (const peer of channel.listeners) peer.socket.close(1008, 'station removed');
  }

  private connect(stationId: string, peer: Listener) {
    let existing = this.channels.get(stationId);
    if (!existing) {
      existing = { listeners: new Set(), speaker: null, startedAt: 0, lastAudio: 0 };
      this.channels.set(stationId, existing);
    }
    const channel = existing;
    const { socket } = peer;
    channel.listeners.add(peer);
    socket.binaryType = 'nodebuffer';
    socket.on('error', () => socket.terminate());
    socket.on('pong', () => {
      peer.lastPong = Date.now();
    });
    socket.once('close', () => this.leave(stationId, channel, peer));
    let windowEnd = 0;
    let audioFrames = 0;
    let controls = 0;
    socket.on('message', (raw, binary) => {
      if (socket.readyState !== 1) return;
      if (peer.expiresAt <= this.now()) return socket.close(1008, 'session expired');
      const time = Date.now();
      if (time >= windowEnd) {
        windowEnd = time + 1000;
        audioFrames = controls = 0;
      }
      this.expireTurn(channel, time);
      if (binary) {
        if (!Buffer.isBuffer(raw) || raw.length !== frameBytes)
          return socket.close(1003, 'invalid PCM frame');
        if (++audioFrames > 40) return socket.close(1008, 'audio rate');
        if (channel.speaker !== peer) return;
        channel.lastAudio = time;
        for (const listener of channel.listeners) {
          if (listener.participant !== peer.participant) this.send(listener, raw);
        }
        return;
      }
      if (++controls > 12) return socket.close(1008, 'control rate');
      try {
        const message = voiceClientMessageSchema.parse(JSON.parse(raw.toString()));
        if (message.type === 'release') {
          if (channel.speaker === peer) this.endTurn(channel);
        } else if (participantCount(channel) < 2) {
          this.send(peer, JSON.stringify({ type: 'error', message: '请等其他成员加入后再发言。' }));
        } else if (channel.speaker && channel.speaker !== peer) {
          this.send(peer, JSON.stringify({ type: 'error', message: '有人正在发言，请稍后再试。' }));
        } else if (!channel.speaker) {
          channel.speaker = peer;
          channel.startedAt = channel.lastAudio = time;
          this.notify(channel);
        }
      } catch {
        socket.close(1008, 'invalid voice control');
      }
    });
    this.notify(channel);
  }

  install(
    app: FastifyInstance,
    credentials: (req: FastifyRequest) => { hash: string; session: Session },
  ) {
    type Query = { activityId?: string; stationId?: string };
    app.get<{ Querystring: Query }>(
      '/ws/voice',
      {
        websocket: true,
        preValidation: async (req) => {
          if (!this.config.allowedOrigins.includes(req.headers.origin ?? '')) throw forbidden();
          const { session } = credentials(req);
          const { activityId, stationId } = req.query;
          if (typeof activityId !== 'string' || typeof stationId !== 'string') throw forbidden();
          requireActivity(this.db, session, activityId);
          requireStation(this.db, activityId, stationId);
          if (session.role === 'station' && session.stationId !== stationId) throw forbidden();
        },
      },
      (socket, req) => {
        try {
          const { hash, session } = credentials(req);
          requireStation(this.db, req.query.activityId!, req.query.stationId!);
          const lease = this.db.one<{ expiresAt: number }>(
            'SELECT expires_at AS expiresAt FROM sessions WHERE token_hash=?',
            hash,
          );
          if (!lease) throw unauthorized();
          const name =
            session.role === 'manager'
              ? (session.username ?? '活动负责人')
              : (this.db.one<{ name: string }>(
                  'SELECT name FROM station_members WHERE id=?',
                  session.actorId,
                )?.name ?? '岗位成员');
          this.connect(req.query.stationId!, {
            socket,
            participant: session.role + ':' + session.actorId,
            hash,
            name,
            expiresAt: lease.expiresAt,
            lastPong: Date.now(),
          });
        } catch {
          socket.close(1008, 'session expired');
        }
      },
    );
  }
}

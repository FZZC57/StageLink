import type { FastifyInstance, FastifyRequest } from 'fastify';
import { randomUUID } from 'node:crypto';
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
  acceptsCalls: boolean;
  call: DirectCall | null;
}

interface Floor {
  speaker: Listener | null;
  startedAt: number;
  lastAudio: number;
}

interface DirectCall {
  id: string;
  caller: Listener;
  callee: Listener;
  ringing: Set<Listener>;
  accepted: boolean;
  ringUntil: number;
  floor: Floor;
}

interface Channel {
  listeners: Set<Listener>;
  floor: Floor;
}

function newFloor(): Floor {
  return { speaker: null, startedAt: 0, lastAudio: 0 };
}

function groupListeners(channel: Channel) {
  return Array.from(channel.listeners).filter((listener) => !listener.call?.accepted);
}

function participantCount(listeners: Listener[]) {
  return new Set(listeners.map((peer) => peer.participant)).size;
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

  private notify(channel: Channel) {
    const group = groupListeners(channel);
    const listeners = participantCount(group);
    if (listeners < 2) channel.floor.speaker = null;
    const busy = new Set(Array.from(channel.listeners).filter((p) => p.call).map((p) => p.participant));
    const contacts = new Map<string, string>();
    for (const listener of group) {
      if (listener.acceptsCalls && !busy.has(listener.participant))
        contacts.set(listener.participant, listener.name);
    }
    for (const peer of channel.listeners) {
      const call = peer.call;
      const floor = call?.accepted ? call.floor : channel.floor;
      const state: VoiceServerMessage = {
        type: 'state',
        listeners: call?.accepted ? 2 : listeners,
        speaker: floor.speaker?.name ?? null,
        selfSpeaking: floor.speaker === peer,
      };
      if (peer.acceptsCalls) {
        if (floor.speaker) state.speakerParticipant = floor.speaker.participant;
        if (call) {
          const outgoing = call.caller === peer;
          const other = outgoing ? call.callee : call.caller;
          state.contacts = [];
          state.call = {
            id: call.id,
            participant: other.participant,
            name: other.name,
            phase: call.accepted ? 'active' : outgoing ? 'outgoing' : 'incoming',
          };
        } else {
          state.call = null;
          state.contacts = Array.from(contacts, ([participant, name]) => ({ participant, name }))
            .filter((entry) => entry.participant !== peer.participant);
        }
      }
      this.send(peer, JSON.stringify(state));
    }
  }

  private endTurn(channel: Channel, floor: Floor, reason?: string) {
    if (reason && floor.speaker) {
      this.send(floor.speaker, JSON.stringify({ type: 'error', message: reason }));
    }
    floor.speaker = null;
    this.notify(channel);
  }

  private clearCall(call: DirectCall) {
    call.floor.speaker = null;
    call.caller.call = null;
    call.callee.call = null;
    for (const listener of call.ringing) listener.call = null;
    call.ringing.clear();
  }

  private leave(stationId: string, channel: Channel, peer: Listener) {
    if (!channel.listeners.delete(peer)) return;
    const call = peer.call;
    if (call) {
      call.ringing.delete(peer);
      peer.call = null;
      if (call.accepted || call.caller === peer || !call.ringing.size) this.clearCall(call);
    }
    if (channel.floor.speaker === peer) channel.floor.speaker = null;
    if (channel.listeners.size > 0) this.notify(channel);
    else if (this.channels.get(stationId) === channel) this.channels.delete(stationId);
  }

  private expireTurn(channel: Channel, floor: Floor, time: number) {
    if (
      floor.speaker &&
      (time - floor.startedAt >= maxTurnMs || time - floor.lastAudio >= maxSilenceMs)
    ) {
      this.endTurn(channel, floor, '本次发言已结束，可重新按下说话。');
    }
  }

  expireTurns() {
    const time = Date.now();
    for (const channel of this.channels.values()) {
      this.expireTurn(channel, channel.floor, time);
      for (const peer of channel.listeners) {
        const call = peer.call;
        if (call?.caller !== peer) continue;
        if (call.accepted) this.expireTurn(channel, call.floor, time);
        else if (time >= call.ringUntil) {
          this.clearCall(call);
          this.notify(channel);
        }
      }
    }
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

  private invite(channel: Channel, caller: Listener, participant: string, time: number) {
    const peers = Array.from(channel.listeners);
    const ringing = peers.filter((peer) =>
      peer.participant === participant && peer.acceptsCalls && peer.socket.readyState === 1,
    );
    const callee = ringing[0];
    const involved = (peer: Listener) => peer.participant === participant || peer.participant === caller.participant;
    if (!caller.acceptsCalls || !callee || caller.participant === participant ||
      peers.some((peer) => peer.call && involved(peer)) ||
      (channel.floor.speaker && involved(channel.floor.speaker))) {
      this.send(caller, JSON.stringify({ type: 'error', message: '对方正在忙或已离开频道，请稍后再试。' }));
      return;
    }
    const call: DirectCall = {
      id: randomUUID(), caller, callee, ringing: new Set(ringing),
      accepted: false, ringUntil: time + 30_000, floor: newFloor(),
    };
    caller.call = call;
    for (const listener of ringing) listener.call = call;
    this.notify(channel);
  }

  private connect(stationId: string, peer: Listener) {
    let existing = this.channels.get(stationId);
    if (!existing) {
      existing = { listeners: new Set(), floor: newFloor() };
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
      const call = peer.call;
      const floor = call?.accepted ? call.floor : channel.floor;
      this.expireTurn(channel, floor, time);
      if (binary) {
        if (!Buffer.isBuffer(raw) || raw.length !== frameBytes)
          return socket.close(1003, 'invalid PCM frame');
        if (++audioFrames > 40) return socket.close(1008, 'audio rate');
        if (floor.speaker !== peer) return;
        floor.lastAudio = time;
        if (call?.accepted) this.send(call.caller === peer ? call.callee : call.caller, raw);
        else for (const listener of channel.listeners) {
          if (!listener.call?.accepted && listener.participant !== peer.participant) this.send(listener, raw);
        }
        return;
      }
      if (++controls > 12) return socket.close(1008, 'control rate');
      try {
        const message = voiceClientMessageSchema.parse(JSON.parse(raw.toString()));
        if (message.type === 'invite') return this.invite(channel, peer, message.participant, time);
        if (message.type === 'accept' || message.type === 'end') {
          if (!call || call.id !== message.callId) return;
          if (message.type === 'end') this.clearCall(call);
          else if (!call.ringing.has(peer) || call.accepted) return;
          else if (time >= call.ringUntil) this.clearCall(call);
          else {
            // 同一人可在多个页面收到邀请，第一处接听的连接独占这端的音频。
            for (const listener of call.ringing) {
              if (listener !== peer) listener.call = null;
            }
            call.ringing.clear();
            call.callee = peer;
            call.accepted = true;
          }
          this.notify(channel);
          return;
        }
        // 带旧通话编号的发言申请不能在挂断后落入岗位广播。
        if (message.callId !== (call?.accepted ? call.id : undefined)) return;
        if (message.type === 'release') {
          if (floor.speaker === peer) this.endTurn(channel, floor);
        } else if (call && !call.accepted) {
          this.send(peer, JSON.stringify({ type: 'error', message: '请先处理当前对讲邀请。' }));
        } else if (!call && participantCount(groupListeners(channel)) < 2) {
          this.send(peer, JSON.stringify({ type: 'error', message: '请等其他成员加入后再发言。' }));
        } else if (floor.speaker && floor.speaker !== peer) {
          this.send(peer, JSON.stringify({ type: 'error', message: '有人正在发言，请稍后再试。' }));
        } else if (!floor.speaker) {
          floor.speaker = peer;
          floor.startedAt = floor.lastAudio = time;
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
    type Query = { activityId?: string; stationId?: string; calls?: string };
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
            acceptsCalls: req.query.calls === '1',
            call: null,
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

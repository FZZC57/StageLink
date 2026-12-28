import { VOICE_FRAME_SAMPLES, VOICE_SAMPLE_RATE, voiceServerMessageSchema } from '@stagelink/contracts';
import type { Session, VoiceState } from '@stagelink/contracts';
import captureModule from './voice-capture.js?url&no-inline';

type ChannelView = {
  phase: 'idle' | 'joining' | 'joined';
  mic: 'off' | 'opening' | 'asking' | 'on';
  listeners: number;
  speaker: string | null;
  speakerParticipant?: string;
  notice: string;
  contacts: VoiceState['contacts'];
  call: NonNullable<VoiceState['call']> | null;
};

const idle: ChannelView = {
  phase: 'idle', mic: 'off', listeners: 0, speaker: null, notice: '', contacts: undefined, call: null,
};

function micError(error: unknown) {
  const name = error instanceof DOMException ? error.name : '';
  if (name === 'NotAllowedError') return '麦克风权限被拒绝。可在浏览器的网站设置中允许后再试。';
  if (name === 'NotFoundError') return '没有找到麦克风，请连接后重试。';
  if (name === 'NotReadableError') return '麦克风暂时无法使用，请检查设备和系统权限。';
  return '无法启动麦克风，请检查设备或使用支持语音采集的浏览器。';
}

export class VoiceChannel {
  private view = idle;
  private subscribers = new Set<() => void>();
  private socket: WebSocket | null = null;
  private context: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private encoder: AudioWorkletNode | null = null;
  private captureAttempt = 0;
  private encoderReady: Promise<void> | null = null;
  private playAt = 0;
  private playing = new Set<AudioBufferSourceNode>();
  private joinTimer?: number;

  constructor(
    private activityId: string,
    private stationId: string,
    private role: Session['role'],
  ) {}

  read = () => this.view;
  subscribe = (listener: () => void) => {
    this.subscribers.add(listener);
    return () => {
      this.subscribers.delete(listener);
    };
  };

  private update(patch: Partial<ChannelView>) {
    this.view = { ...this.view, ...patch };
    this.subscribers.forEach((listener) => listener());
  }

  join = async () => {
    if (this.view.phase !== 'idle') return;
    this.update({ phase: 'joining', notice: '' });
    let audio: AudioContext | null = null;
    try {
      const context = new AudioContext({ latencyHint: 'interactive' });
      this.context = audio = context;
      this.joinTimer = window.setTimeout(() => this.leave('连接超时，请重新加入收听。'), 10000);
      await audio.resume();
      if (audio !== this.context) return;
      context.onstatechange = () => {
        if (context.state !== 'running') this.leave('设备音频已中断。恢复声音后，请重新加入收听。');
      };
      const url = new URL('/ws/voice', location.href);
      url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
      url.search = new URLSearchParams({
        activityId: this.activityId,
        stationId: this.stationId,
        role: this.role,
        calls: '1',
      }).toString();
      const socket = new WebSocket(url);
      this.socket = socket;
      socket.binaryType = 'arraybuffer';
      socket.onclose = () => {
        if (this.socket === socket) this.leave('频道连接已关闭，可以重新加入收听。');
      };
      socket.onmessage = ({ data }) => {
        if (this.socket !== socket) return;
        try {
          if (data instanceof ArrayBuffer) {
            this.play(context, data);
            return;
          }
          const message = voiceServerMessageSchema.parse(JSON.parse(data));
          if (message.type === 'error') {
            this.stopMic();
            this.update({ mic: 'off', notice: message.message });
            return;
          }
          window.clearTimeout(this.joinTimer);
          const previous = this.view.call;
          const call = message.call ?? null;
          if (previous?.id !== call?.id || previous?.phase !== call?.phase) {
            this.stopMic();
            if (previous?.phase === 'active' || call?.phase === 'active') this.stopPlayback();
            this.update({ mic: 'off', notice: previous && !call
              ? previous.phase === 'active' ? '单独对讲已结束，已回到岗位频道。' : '对讲邀请已结束。'
              : '' });
          }
          if (message.listeners < 2 && this.view.mic !== 'off') {
            this.release();
            this.update({ notice: '其他成员已离开，麦克风已关闭。' });
          } else if (message.selfSpeaking && this.view.mic === 'asking' && this.source && this.encoder) {
            this.source.connect(this.encoder);
            this.update({ mic: 'on' });
          } else if (!message.selfSpeaking && this.view.mic === 'on') {
            this.stopMic();
            this.update({ mic: 'off', notice: '本次讲话已结束。' });
          }
          this.update({ phase: 'joined', listeners: message.listeners, speaker: message.speaker,
            speakerParticipant: message.speakerParticipant, call, contacts: message.contacts });
        } catch {
          this.leave('语音数据异常，请重新加入收听。');
        }
      };
    } catch {
      if (this.context === audio) this.leave('无法开启频道，请检查声音设备和浏览器。');
    }
  };

  private play(audio: AudioContext, frame: ArrayBuffer) {
    if (frame.byteLength !== VOICE_FRAME_SAMPLES * 2 || audio.state !== 'running') return;
    const now = audio.currentTime;
    // 网络恢复时跳过积压的帧，避免听到数秒前的现场对话。
    if (this.playAt - now > 0.24) return;
    const buffer = audio.createBuffer(1, VOICE_FRAME_SAMPLES, VOICE_SAMPLE_RATE);
    const out = buffer.getChannelData(0);
    const input = new DataView(frame);
    for (let i = 0; i < out.length; i++) out[i] = input.getInt16(i * 2, true) / 32768;
    const source = audio.createBufferSource();
    source.buffer = buffer;
    source.connect(audio.destination);
    this.playing.add(source);
    source.onended = () => {
      this.playing.delete(source);
      source.disconnect();
    };
    const start = this.playAt >= now ? this.playAt : now + 0.04;
    source.start(start);
    this.playAt = start + buffer.duration;
  }

  private stopPlayback() {
    for (const source of this.playing) source.stop();
    this.playing.clear();
    this.playAt = 0;
  }

  invite = (participant: string) => {
    if (this.socket?.readyState === WebSocket.OPEN && !this.view.call && this.view.mic === 'off')
      this.socket.send(JSON.stringify({ type: 'invite', participant }));
  };

  answer = (type: 'accept' | 'end') => {
    if (this.view.call && this.socket?.readyState === WebSocket.OPEN) {
      this.release();
      this.socket.send(JSON.stringify({ type, callId: this.view.call.id }));
    }
  };

  talk = async () => {
    const audio = this.context;
    const socket = this.socket;
    if (
      !audio ||
      socket?.readyState !== WebSocket.OPEN ||
      this.view.listeners < 2 ||
      (this.view.call && this.view.call.phase !== 'active') ||
      this.view.mic !== 'off' ||
      this.view.speaker !== null
    )
      return;
    if (!navigator.mediaDevices?.getUserMedia || !audio.audioWorklet) {
      this.update({ notice: '当前浏览器无法启用麦克风。手机请使用受信任的 HTTPS 地址。' });
      return;
    }
    const attempt = ++this.captureAttempt;
    this.update({ mic: 'opening', notice: '' });
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true },
        video: false,
      });
      if (attempt !== this.captureAttempt) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      this.stream = stream;
      stream.getAudioTracks().forEach((track) => {
        track.onended = () => {
          this.release();
          this.update({ notice: '麦克风已断开，请重新连接设备。' });
        };
      });
      this.encoderReady ??= audio.audioWorklet.addModule(captureModule);
      await this.encoderReady;
      if (attempt !== this.captureAttempt) return;
      this.source = audio.createMediaStreamSource(stream);
      const encoder = new AudioWorkletNode(audio, 'stagelink-voice-capture', {
        channelCount: 1,
        channelCountMode: 'explicit',
        processorOptions: { targetRate: VOICE_SAMPLE_RATE, frameSize: VOICE_FRAME_SAMPLES },
      });
      this.encoder = encoder;
      encoder.connect(audio.destination);
      encoder.port.onmessage = ({ data }: MessageEvent<ArrayBuffer>) => {
        if (
          attempt === this.captureAttempt &&
          this.view.mic === 'on' &&
          socket.readyState === WebSocket.OPEN &&
          socket.bufferedAmount < 4 * VOICE_FRAME_SAMPLES * 2
        )
          socket.send(data);
      };
      this.update({ mic: 'asking' });
      socket.send(JSON.stringify({ type: 'talk', callId: this.view.call?.id }));
    } catch (error) {
      if (attempt !== this.captureAttempt) return;
      this.stopMic();
      this.encoderReady = null;
      this.update({ mic: 'off', notice: micError(error) });
    }
  };

  private stopMic() {
    this.captureAttempt++;
    this.stream?.getTracks().forEach((track) => {
      track.onended = null;
      track.stop();
    });
    this.stream = null;
    this.source?.disconnect();
    this.source = null;
    this.encoder?.disconnect();
    if (this.encoder) {
      this.encoder.port.postMessage('stop');
      this.encoder.port.onmessage = null;
      this.encoder.port.close();
    }
    this.encoder = null;
  }

  release = () => {
    const requested = this.view.mic === 'asking' || this.view.mic === 'on';
    this.stopMic();
    if (requested && this.socket?.readyState === WebSocket.OPEN)
      this.socket.send(JSON.stringify({ type: 'release', callId: this.view.call?.id }));
    this.update({ mic: 'off' });
  };

  leave = (notice = '') => {
    window.clearTimeout(this.joinTimer);
    this.stopMic();
    this.stopPlayback();
    const socket = this.socket;
    this.socket = null;
    socket?.close();
    if (this.context) {
      this.context.onstatechange = null;
      void this.context.close().catch(() => {});
    }
    this.context = null;
    this.encoderReady = null;
    this.playAt = 0;
    this.update({ ...idle, notice });
  };
}

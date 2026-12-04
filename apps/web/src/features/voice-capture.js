class VoiceCapture extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.frameSize = options.processorOptions.frameSize;
    this.ratio = sampleRate / options.processorOptions.targetRate;
    this.remaining = this.ratio;
    this.sum = 0;
    this.index = 0;
    this.active = true;
    this.port.onmessage = () => {
      this.active = false;
    };
    this.frame = new DataView(new ArrayBuffer(this.frameSize * 2));
  }

  process(inputs) {
    if (!this.active) return false;
    const channel = inputs[0]?.[0];
    if (!channel) return true;
    for (const sample of channel) {
      // 按输入采样覆盖的时间加权，兼容 44.1 kHz 和 48 kHz 的麦克风。
      let weight = 1;
      while (weight > 1e-8) {
        const part = Math.min(weight, this.remaining);
        this.sum += sample * part;
        this.remaining -= part;
        weight -= part;
        if (this.remaining > 1e-8) continue;
        const value = Math.max(-1, Math.min(1, this.sum / this.ratio));
        this.frame.setInt16(this.index++ * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true);
        this.remaining = this.ratio;
        this.sum = 0;
        if (this.index === this.frameSize) {
          const buffer = this.frame.buffer;
          this.port.postMessage(buffer, [buffer]);
          this.frame = new DataView(new ArrayBuffer(this.frameSize * 2));
          this.index = 0;
        }
      }
    }
    return true;
  }
}

registerProcessor('stagelink-voice-capture', VoiceCapture);

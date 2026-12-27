// This module is loaded only in an AudioWorkletGlobalScope by the renderer.
export interface RemoteMicrophonePacket {
  readonly pcm: Uint8Array<ArrayBuffer>;
  readonly at: number;
}

declare const currentFrame: number;
declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: typeof AudioWorkletProcessor): void;

// Web Audio resamples the input at the AudioContext boundary. An audio render quantum
// can straddle two 20 ms frames, so keep the partial packet between process() calls.
const FRAME_SAMPLES = 480;
const MAX_PENDING = 2;

class RemoteMicrophoneProcessor extends AudioWorkletProcessor {
  private packet = new DataView(new ArrayBuffer(FRAME_SAMPLES * 2));
  private position = 0;
  private pending = 0;

  constructor() {
    super();
    if (sampleRate !== 24_000) throw new Error("Unexpected microphone sample rate");
    this.port.onmessage = ({ data }) => {
      if (data === "ack" && this.pending > 0) this.pending--;
    };
  }

  process(inputs: Float32Array[][]): boolean {
    const samples = inputs[0]?.[0];
    if (!samples) {
      this.position = 0;
      return true;
    }
    for (let i = 0; i < samples.length; i++) {
      const value = Math.round(samples[i]! * 32_768);
      this.packet.setInt16(this.position * 2, Math.max(-32_768, Math.min(32_767, value)), true);
      if (++this.position !== FRAME_SAMPLES) continue;
      this.position = 0;
      // A stalled renderer must not accumulate a queue of speech in the MessagePort.
      if (this.pending >= MAX_PENDING) continue;
      const pcm = new Uint8Array(this.packet.buffer);
      const frame: RemoteMicrophonePacket = { pcm, at: (currentFrame + i + 1) / sampleRate };
      this.port.postMessage(frame, [pcm.buffer]);
      this.packet = new DataView(new ArrayBuffer(FRAME_SAMPLES * 2));
      this.pending++;
    }
    return true;
  }
}

registerProcessor("pac-remote-microphone", RemoteMicrophoneProcessor);

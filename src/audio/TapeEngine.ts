import { playMechanicalClick, type ClickKind } from './clickSynth';

export type TransportMode = 'stopped' | 'playing' | 'recording';

export interface TapeTelemetry {
  playhead: number;
  length: number;
  velocity: number;
  peak: number;
  rms: number;
  mode: TransportMode;
  wheelHeld: boolean;
  sampleRate: number;
}

export interface ExportedBuffer {
  samples: Float32Array;
  length: number;
  sampleRate: number;
  peaks: Float32Array;
}

type TelemetryListener = (t: TapeTelemetry) => void;
type WaveformListener = (peaks: Float32Array, length: number) => void;

interface AudioSessionLike {
  type: 'auto' | 'playback' | 'transient' | 'transient-solo' | 'ambient' | 'play-and-record';
}

interface NavigatorWithExtras extends Navigator {
  audioSession?: AudioSessionLike;
}

/**
 * Main-thread controller for the TP-7 AudioWorklet virtual tape machine.
 * Handles iOS Safari audio unlocking, AudioSession speaker routing,
 * microphone lifecycle, Screen Wake Lock, and zero-copy buffer transfers.
 */
export class TapeEngine {
  private ctx: AudioContext | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private micStream: MediaStream | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private wakeLock: WakeLockSentinel | null = null;

  private initPromise: Promise<void> | null = null;
  private telemetryListeners = new Set<TelemetryListener>();
  private waveformListeners = new Set<WaveformListener>();
  private pendingExports = new Map<number, (data: ExportedBuffer) => void>();
  private nextRequestId = 1;

  public clicksEnabled = true;

  private lastTelemetry: TapeTelemetry = {
    playhead: 0,
    length: 0,
    velocity: 0,
    peak: 0,
    rms: 0,
    mode: 'stopped',
    wheelHeld: false,
    sampleRate: 48000,
  };

  public get sampleRate(): number {
    return this.ctx?.sampleRate ?? 48000;
  }

  public get telemetry(): TapeTelemetry {
    return this.lastTelemetry;
  }

  public get isInitialized(): boolean {
    return Boolean(this.ctx && this.workletNode);
  }

  public onTelemetry(cb: TelemetryListener): () => void {
    this.telemetryListeners.add(cb);
    return () => this.telemetryListeners.delete(cb);
  }

  public onWaveform(cb: WaveformListener): () => void {
    this.waveformListeners.add(cb);
    return () => this.waveformListeners.delete(cb);
  }

  public click(kind: ClickKind = 'key'): void {
    playMechanicalClick(this.ctx, kind, this.clicksEnabled);
  }

  private setIOSAudioSession(type: AudioSessionLike['type']): void {
    try {
      const nav = navigator as NavigatorWithExtras;
      if (nav.audioSession) {
        nav.audioSession.type = type;
      }
    } catch {
      // Ignore on unsupported browsers
    }
  }

  private async acquireWakeLock(): Promise<void> {
    try {
      const nav = navigator as NavigatorWithExtras;
      if (nav.wakeLock && !this.wakeLock) {
        this.wakeLock = await nav.wakeLock.request('screen');
      }
    } catch {
      // Wake lock optional (e.g. low battery mode)
    }
  }

  private async releaseWakeLock(): Promise<void> {
    try {
      if (this.wakeLock) {
        await this.wakeLock.release();
        this.wakeLock = null;
      }
    } catch {
      this.wakeLock = null;
    }
  }

  /**
   * Must be called from a user gesture on iOS Safari to unlock Web Audio.
   */
  public async ensureInitialized(): Promise<void> {
    if (this.ctx && this.workletNode) {
      if (this.ctx.state === 'suspended') {
        await this.ctx.resume();
      }
      return;
    }

    if (this.initPromise) {
      await this.initPromise;
      if (this.ctx && this.ctx.state === 'suspended') {
        await this.ctx.resume();
      }
      return;
    }

    this.initPromise = (async () => {
      this.setIOSAudioSession('playback');

      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;

      const ctx = new AudioCtx({ latencyHint: 'interactive' });
      this.ctx = ctx;

      if (ctx.state === 'suspended') {
        await ctx.resume();
      }

      const workletUrl = `${import.meta.env.BASE_URL}worklets/tape-processor.js`;
      await ctx.audioWorklet.addModule(workletUrl);

      const node = new AudioWorkletNode(ctx, 'tape-processor', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
      });

      node.port.onmessage = (event) => {
        const data = event.data;
        if (!data) return;

        if (data.type === 'telemetry') {
          this.lastTelemetry = {
            playhead: data.playhead,
            length: data.length,
            velocity: data.velocity,
            peak: data.peak,
            rms: data.rms,
            mode: data.mode,
            wheelHeld: data.wheelHeld,
            sampleRate: data.sampleRate,
          };
          for (const cb of this.telemetryListeners) {
            cb(this.lastTelemetry);
          }
          if (data.mode === 'stopped' && !data.wheelHeld) {
            void this.releaseWakeLock();
          }
        } else if (data.type === 'waveform') {
          for (const cb of this.waveformListeners) {
            cb(data.peaks, data.length);
          }
        } else if (data.type === 'bufferData') {
          const resolve = this.pendingExports.get(data.requestId);
          if (resolve) {
            this.pendingExports.delete(data.requestId);
            resolve({
              samples: data.samples,
              length: data.length,
              sampleRate: data.sampleRate,
              peaks: data.peaks,
            });
          }
        }
      };

      node.connect(ctx.destination);
      this.workletNode = node;
      this.lastTelemetry.sampleRate = ctx.sampleRate;
    })();

    try {
      await this.initPromise;
    } catch (err) {
      this.initPromise = null;
      throw err;
    }
  }

  public async loadBuffer(
    samples: Float32Array,
    opts?: { playhead?: number; loopEnabled?: boolean; loopStart?: number; loopEnd?: number }
  ): Promise<void> {
    await this.ensureInitialized();
    const copy = new Float32Array(samples);
    this.workletNode?.port.postMessage(
      {
        type: 'load',
        samples: copy,
        playhead: opts?.playhead ?? 0,
        loopEnabled: opts?.loopEnabled ?? false,
        loopStart: opts?.loopStart ?? 0,
        loopEnd: opts?.loopEnd ?? 0,
      },
      [copy.buffer]
    );
  }

  public async clearTape(): Promise<void> {
    await this.ensureInitialized();
    this.releaseMic();
    this.workletNode?.port.postMessage({ type: 'clear' });
  }

  public async play(): Promise<void> {
    await this.ensureInitialized();
    this.releaseMic();
    this.setIOSAudioSession('playback');
    await this.acquireWakeLock();
    this.workletNode?.port.postMessage({ type: 'play' });
  }

  public pause(): void {
    this.releaseMic();
    this.workletNode?.port.postMessage({ type: 'pause' });
    void this.releaseWakeLock();
  }

  public stop(rewindToStart = false): void {
    this.releaseMic();
    this.setIOSAudioSession('playback');
    this.workletNode?.port.postMessage({ type: 'stop', rewindToStart });
    void this.releaseWakeLock();
  }

  public async startRecording(opts?: { fresh?: boolean; overdub?: boolean }): Promise<void> {
    await this.ensureInitialized();
    if (!this.ctx || !this.workletNode) return;

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error(
        'Microphone recording requires HTTPS (or localhost) in a compatible browser.'
      );
    }

    this.setIOSAudioSession('play-and-record');

    // Request crisp unprocessed audio for music/field recording
    if (!this.micStream) {
      this.micStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          channelCount: 1,
        },
        video: false,
      });
    }

    if (this.micSource) {
      this.micSource.disconnect();
    }
    this.micSource = this.ctx.createMediaStreamSource(this.micStream);
    this.micSource.connect(this.workletNode);

    await this.acquireWakeLock();

    this.workletNode.port.postMessage({
      type: 'record',
      fresh: Boolean(opts?.fresh),
      overdub: Boolean(opts?.overdub),
    });
  }

  private releaseMic(): void {
    if (this.micSource) {
      try {
        this.micSource.disconnect();
      } catch {
        // ignore
      }
      this.micSource = null;
    }
    if (this.micStream) {
      for (const track of this.micStream.getTracks()) {
        track.stop();
      }
      this.micStream = null;
    }
  }

  public setRate(rate: number): void {
    this.workletNode?.port.postMessage({ type: 'setRate', rate });
  }

  public setShuttle(rate: number | null): void {
    if (rate !== null && this.ctx?.state === 'suspended') {
      void this.ctx.resume();
    }
    this.workletNode?.port.postMessage({ type: 'setShuttle', rate });
  }

  public seek(sample: number): void {
    this.workletNode?.port.postMessage({ type: 'seek', sample });
  }

  public setLoop(enabled: boolean, start: number, end: number): void {
    this.workletNode?.port.postMessage({ type: 'setLoop', enabled, start, end });
  }

  public setGains(opts: { inputGain?: number; outputGain?: number; monitorInput?: boolean }): void {
    this.workletNode?.port.postMessage({ type: 'setGains', ...opts });
  }

  public wheelDown(): void {
    if (this.ctx?.state === 'suspended') {
      void this.ctx.resume();
    }
    this.workletNode?.port.postMessage({ type: 'wheelDown' });
  }

  public wheelDelta(deltaSamples: number): void {
    this.workletNode?.port.postMessage({ type: 'wheelDelta', deltaSamples });
  }

  public wheelUp(releaseVelocity: number): void {
    this.workletNode?.port.postMessage({ type: 'wheelUp', releaseVelocity });
  }

  public async exportBuffer(): Promise<ExportedBuffer> {
    await this.ensureInitialized();
    return new Promise((resolve) => {
      const requestId = this.nextRequestId++;
      this.pendingExports.set(requestId, resolve);
      this.workletNode?.port.postMessage({ type: 'exportBuffer', requestId });
    });
  }

  public destroy(): void {
    this.releaseMic();
    void this.releaseWakeLock();
    this.workletNode?.disconnect();
    void this.ctx?.close();
    this.workletNode = null;
    this.ctx = null;
  }
}

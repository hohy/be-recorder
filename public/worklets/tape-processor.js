/**
 * TP-7 Virtual Tape Transport AudioWorkletProcessor
 *
 * Implements a real-time magnetic tape machine on the audio thread:
 * - Growable PCM tape buffer with live recording & overdub
 * - Cubic Hermite (Catmull-Rom) interpolated varispeed (-4x to +4x)
 * - Direct-drive finger braking & turntable/reel scrubbing with inertia
 * - Sample-accurate A-B looping with crossfade de-clicking
 * - Real-time RMS/peak metering and live waveform preview buckets
 */

const INITIAL_SECONDS = 30;
const MAX_SECONDS = 60 * 30; // 30 minutes max in-memory per memo
const LOOP_XFADE_SAMPLES = 96;

class TapeProcessor extends AudioWorkletProcessor {
  constructor() {
    super();

    this.capacity = Math.floor(sampleRate * INITIAL_SECONDS);
    this.buffer = new Float32Array(this.capacity);
    this.length = 0;

    // Transport state: 'stopped' | 'playing' | 'recording'
    this.mode = 'stopped';
    this.overdub = false;
    this.monitorInput = false;

    // Tape physics
    this.playhead = 0;
    this.nominalRate = 1.0; // User-selected varispeed (-2x .. +2x, etc.)
    this.shuttleRate = null; // Non-null when left rocker FF/REW is held
    this.currentVelocity = 0;
    this.outputGate = 0;

    // Wheel touch / scrub physics
    this.wheelHeld = false;
    this.wasPlayingBeforeWheel = false;
    this.scrubTarget = 0;
    this.coastVelocity = 0;

    // Loop A-B state (in samples)
    this.loopEnabled = false;
    this.loopStart = 0;
    this.loopEnd = 0;

    // Gain controls
    this.inputGain = 1.0;
    this.outputGain = 0.9;

    // Telemetry throttling
    this.telemetryCounter = 0;
    this.telemetryInterval = Math.max(512, Math.floor(sampleRate / 45));
    this.meterPeak = 0;
    this.meterSumSq = 0;
    this.meterSamples = 0;

    // Live recording waveform chunking
    this.recDirty = false;
    this.waveformCounter = 0;
    this.waveformInterval = Math.max(2048, Math.floor(sampleRate / 12));

    this.port.onmessage = (event) => {
      this.handleMessage(event.data);
    };
  }

  handleMessage(msg) {
    if (!msg || !msg.type) return;

    switch (msg.type) {
      case 'load': {
        const samples = msg.samples instanceof Float32Array ? msg.samples : new Float32Array(msg.samples || 0);
        const targetCap = Math.max(Math.floor(sampleRate * INITIAL_SECONDS), samples.length + Math.floor(sampleRate * 10));
        this.capacity = Math.min(targetCap, Math.floor(sampleRate * MAX_SECONDS));
        this.buffer = new Float32Array(this.capacity);
        const copyLen = Math.min(samples.length, this.capacity);
        this.buffer.set(samples.subarray(0, copyLen), 0);
        this.length = copyLen;
        this.playhead = Math.min(msg.playhead ?? 0, this.length);
        this.mode = 'stopped';
        this.currentVelocity = 0;
        this.coastVelocity = 0;
        this.shuttleRate = null;
        this.wheelHeld = false;
        this.loopEnabled = Boolean(msg.loopEnabled && msg.loopEnd > msg.loopStart);
        this.loopStart = Math.max(0, Math.min(msg.loopStart ?? 0, this.length));
        this.loopEnd = Math.max(0, Math.min(msg.loopEnd ?? 0, this.length));
        this.recDirty = false;
        this.emitTelemetry(true);
        break;
      }

      case 'clear': {
        this.length = 0;
        this.playhead = 0;
        this.mode = 'stopped';
        this.currentVelocity = 0;
        this.coastVelocity = 0;
        this.loopEnabled = false;
        this.loopStart = 0;
        this.loopEnd = 0;
        this.recDirty = false;
        this.emitTelemetry(true);
        break;
      }

      case 'play': {
        if (this.length <= 0) break;
        if (this.mode === 'recording') {
          this.recDirty = true;
        }
        // If at end and playing forward, wrap to start (or loopStart)
        if (this.nominalRate > 0 && this.playhead >= this.length - 4) {
          this.playhead = this.loopEnabled ? this.loopStart : 0;
        } else if (this.nominalRate < 0 && this.playhead <= 4) {
          this.playhead = this.loopEnabled ? this.loopEnd : this.length - 1;
        }
        this.mode = 'playing';
        this.coastVelocity = 0;
        this.emitTelemetry(true);
        break;
      }

      case 'pause': {
        if (this.mode === 'playing') {
          this.mode = 'stopped';
        } else if (this.mode === 'recording') {
          this.mode = 'stopped';
          this.recDirty = true;
        }
        this.emitTelemetry(true);
        break;
      }

      case 'stop': {
        const wasRecording = this.mode === 'recording';
        this.mode = 'stopped';
        this.shuttleRate = null;
        this.coastVelocity = 0;
        if (msg.rewindToStart) {
          this.playhead = this.loopEnabled ? this.loopStart : 0;
        }
        if (wasRecording) {
          this.recDirty = true;
        }
        this.emitTelemetry(true);
        break;
      }

      case 'record': {
        this.overdub = Boolean(msg.overdub);
        if (msg.fresh) {
          this.length = 0;
          this.playhead = 0;
          this.loopEnabled = false;
          this.loopStart = 0;
          this.loopEnd = 0;
        } else {
          // Clamp playhead within existing length
          this.playhead = Math.max(0, Math.min(this.playhead, this.length));
        }
        this.shuttleRate = null;
        this.wheelHeld = false;
        this.coastVelocity = 0;
        this.mode = 'recording';
        this.currentVelocity = 1.0;
        this.recDirty = true;
        this.emitTelemetry(true);
        break;
      }

      case 'setRate': {
        const r = Number(msg.rate);
        if (Number.isFinite(r) && Math.abs(r) >= 0.1) {
          this.nominalRate = Math.max(-4, Math.min(4, r));
        }
        break;
      }

      case 'setShuttle': {
        if (msg.rate === null || msg.rate === undefined) {
          this.shuttleRate = null;
        } else {
          const r = Number(msg.rate);
          if (Number.isFinite(r)) {
            this.shuttleRate = Math.max(-8, Math.min(8, r));
          }
        }
        break;
      }

      case 'seek': {
        const target = Number(msg.sample);
        if (Number.isFinite(target)) {
          this.playhead = Math.max(0, Math.min(target, this.length));
          this.scrubTarget = this.playhead;
          this.emitTelemetry(true);
        }
        break;
      }

      case 'setLoop': {
        this.loopStart = Math.max(0, Math.min(Number(msg.start) || 0, this.length));
        this.loopEnd = Math.max(0, Math.min(Number(msg.end) || 0, this.length));
        this.loopEnabled = Boolean(msg.enabled && this.loopEnd > this.loopStart + 128);
        if (this.loopEnabled) {
          if (this.playhead < this.loopStart || this.playhead > this.loopEnd) {
            this.playhead = this.loopStart;
          }
        }
        this.emitTelemetry(true);
        break;
      }

      case 'setGains': {
        if (typeof msg.inputGain === 'number') {
          this.inputGain = Math.max(0, Math.min(4, msg.inputGain));
        }
        if (typeof msg.outputGain === 'number') {
          this.outputGain = Math.max(0, Math.min(2, msg.outputGain));
        }
        if (typeof msg.monitorInput === 'boolean') {
          this.monitorInput = msg.monitorInput;
        }
        break;
      }

      case 'wheelDown': {
        if (this.mode === 'recording') break;
        this.wheelHeld = true;
        this.wasPlayingBeforeWheel = this.mode === 'playing';
        this.scrubTarget = this.playhead;
        this.coastVelocity = 0;
        break;
      }

      case 'wheelDelta': {
        if (!this.wheelHeld || this.length <= 0) break;
        const deltaSamples = Number(msg.deltaSamples) || 0;
        this.scrubTarget += deltaSamples;
        if (this.loopEnabled && this.loopEnd > this.loopStart + 128) {
          const span = this.loopEnd - this.loopStart;
          while (this.scrubTarget >= this.loopEnd) this.scrubTarget -= span;
          while (this.scrubTarget < this.loopStart) this.scrubTarget += span;
        } else {
          this.scrubTarget = Math.max(0, Math.min(this.length - 1, this.scrubTarget));
        }
        break;
      }

      case 'wheelUp': {
        if (!this.wheelHeld) break;
        this.wheelHeld = false;
        const releaseVel = Number(msg.releaseVelocity) || 0;
        if (this.wasPlayingBeforeWheel) {
          this.mode = 'playing';
          this.coastVelocity = 0;
        } else {
          // Gentle coast inertia when flicked while paused
          this.coastVelocity = Math.max(-5, Math.min(5, releaseVel));
        }
        break;
      }

      case 'exportBuffer': {
        const copy = this.buffer.slice(0, this.length);
        const peaks = this.computeWaveformPeaks(160);
        this.port.postMessage(
          {
            type: 'bufferData',
            requestId: msg.requestId,
            samples: copy,
            length: this.length,
            sampleRate,
            peaks,
          },
          [copy.buffer]
        );
        break;
      }
    }
  }

  ensureCapacity(needed) {
    if (needed <= this.capacity) return true;
    const maxCap = Math.floor(sampleRate * MAX_SECONDS);
    if (this.capacity >= maxCap) return false;
    const nextCap = Math.min(maxCap, Math.max(needed, this.capacity * 2));
    const nextBuf = new Float32Array(nextCap);
    nextBuf.set(this.buffer.subarray(0, this.length), 0);
    this.buffer = nextBuf;
    this.capacity = nextCap;
    return true;
  }

  readSampleCubic(pos) {
    const len = this.length;
    if (len <= 0) return 0;
    const idx = Math.floor(pos);
    const frac = pos - idx;

    const i0 = Math.max(0, Math.min(len - 1, idx - 1));
    const i1 = Math.max(0, Math.min(len - 1, idx));
    const i2 = Math.max(0, Math.min(len - 1, idx + 1));
    const i3 = Math.max(0, Math.min(len - 1, idx + 2));

    const y0 = this.buffer[i0];
    const y1 = this.buffer[i1];
    const y2 = this.buffer[i2];
    const y3 = this.buffer[i3];

    // Catmull-Rom cubic Hermite interpolation
    const c0 = y1;
    const c1 = 0.5 * (y2 - y0);
    const c2 = y0 - 2.5 * y1 + 2.0 * y2 - 0.5 * y3;
    const c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);

    return ((c3 * frac + c2) * frac + c1) * frac + c0;
  }

  readTapeSample(pos) {
    if (this.length <= 0) return 0;
    if (this.loopEnabled && this.loopEnd > this.loopStart + LOOP_XFADE_SAMPLES * 2) {
      const distToEnd = this.loopEnd - pos;
      if (distToEnd >= 0 && distToEnd < LOOP_XFADE_SAMPLES) {
        const t = 1 - distToEnd / LOOP_XFADE_SAMPLES;
        const a = this.readSampleCubic(pos);
        const b = this.readSampleCubic(this.loopStart + (LOOP_XFADE_SAMPLES - distToEnd));
        return a * (1 - t) + b * t;
      }
    }
    return this.readSampleCubic(pos);
  }

  computeWaveformPeaks(buckets) {
    const out = new Float32Array(buckets);
    if (this.length <= 0) return out;
    const step = this.length / buckets;
    for (let b = 0; b < buckets; b++) {
      const start = Math.floor(b * step);
      const end = Math.min(this.length, Math.max(start + 1, Math.floor((b + 1) * step)));
      let maxVal = 0;
      // Stride for fast computation on long buffers
      const stride = Math.max(1, Math.floor((end - start) / 64));
      for (let i = start; i < end; i += stride) {
        const v = Math.abs(this.buffer[i]);
        if (v > maxVal) maxVal = v;
      }
      out[b] = maxVal;
    }
    return out;
  }

  emitTelemetry(force = false) {
    if (!force && this.telemetryCounter < this.telemetryInterval) return;
    this.telemetryCounter = 0;
    const rms = this.meterSamples > 0 ? Math.sqrt(this.meterSumSq / this.meterSamples) : 0;
    const peak = this.meterPeak;
    this.meterPeak = 0;
    this.meterSumSq = 0;
    this.meterSamples = 0;

    this.port.postMessage({
      type: 'telemetry',
      playhead: this.playhead,
      length: this.length,
      velocity: this.currentVelocity,
      peak,
      rms,
      mode: this.mode,
      wheelHeld: this.wheelHeld,
      sampleRate,
    });
  }

  process(inputs, outputs) {
    const output = outputs[0];
    if (!output || output.length === 0) return true;

    const outL = output[0];
    const outR = output.length > 1 ? output[1] : null;
    const frameCount = outL.length;

    const input = inputs[0];
    const inL = input && input.length > 0 ? input[0] : null;
    const inR = input && input.length > 1 ? input[1] : null;

    // Recording path
    if (this.mode === 'recording') {
      const posInt = Math.floor(this.playhead);
      if (!this.ensureCapacity(posInt + frameCount + 128)) {
        // Reached max tape length
        this.mode = 'stopped';
        this.currentVelocity = 0;
        this.emitTelemetry(true);
        return true;
      }

      for (let i = 0; i < frameCount; i++) {
        let sample = 0;
        if (inL) {
          sample = inR ? 0.5 * (inL[i] + inR[i]) : inL[i];
        }
        const gained = Math.tanh(sample * this.inputGain);

        const writeIdx = Math.floor(this.playhead);
        let playOut = 0;

        if (this.overdub && writeIdx < this.length) {
          const existing = this.buffer[writeIdx];
          playOut = existing * this.outputGain;
          this.buffer[writeIdx] = Math.tanh(existing + gained);
        } else {
          this.buffer[writeIdx] = gained;
        }

        if (this.monitorInput) {
          playOut += gained * this.outputGain * 0.7;
        }

        outL[i] = playOut;
        if (outR) outR[i] = playOut;

        this.playhead += 1;
        if (this.playhead > this.length) {
          this.length = Math.floor(this.playhead);
        }

        const absS = Math.abs(gained);
        if (absS > this.meterPeak) this.meterPeak = absS;
        this.meterSumSq += gained * gained;
        this.meterSamples++;
      }

      this.currentVelocity = 1.0;
      this.telemetryCounter += frameCount;
      this.waveformCounter += frameCount;
      if (this.waveformCounter >= this.waveformInterval) {
        this.waveformCounter = 0;
        const peaks = this.computeWaveformPeaks(160);
        this.port.postMessage({ type: 'waveform', peaks, length: this.length });
      }
      this.emitTelemetry(false);
      return true;
    }

    // Playback / Scrub / Stopped path
    const hasLoop = this.loopEnabled && this.loopEnd > this.loopStart + 128;
    const loopSpan = hasLoop ? this.loopEnd - this.loopStart : 0;

    // Slew rates (motor inertia & finger tracking)
    const motorSlew = 1 - Math.exp(-1 / (sampleRate * 0.028)); // ~28ms tape motor response
    const scrubSlew = 1 - Math.exp(-1 / (sampleRate * 0.006)); // ~6ms tight finger tracking
    const coastDecay = Math.exp(-1 / (sampleRate * 0.14)); // ~140ms coast friction
    const gateAttack = 1 - Math.exp(-1 / (sampleRate * 0.004));
    const gateRelease = 1 - Math.exp(-1 / (sampleRate * 0.012));

    let reachedEnd = false;

    for (let i = 0; i < frameCount; i++) {
      let targetVel = 0;
      let slew = motorSlew;

      if (this.wheelHeld) {
        // Direct-drive tracking toward finger scrubTarget
        let err = this.scrubTarget - this.playhead;
        if (hasLoop && loopSpan > 0) {
          if (err > loopSpan * 0.5) err -= loopSpan;
          if (err < -loopSpan * 0.5) err += loopSpan;
        }
        targetVel = Math.max(-7.5, Math.min(7.5, err * 0.014));
        if (Math.abs(err) < 0.75) {
          targetVel = 0;
        }
        slew = scrubSlew;
      } else if (this.shuttleRate !== null && this.length > 0) {
        targetVel = this.shuttleRate;
        slew = motorSlew;
      } else if (this.mode === 'playing' && this.length > 0) {
        targetVel = this.nominalRate;
        slew = motorSlew;
      } else if (Math.abs(this.coastVelocity) > 0.015 && this.length > 0) {
        this.coastVelocity *= coastDecay;
        targetVel = this.coastVelocity;
        slew = scrubSlew;
      } else {
        this.coastVelocity = 0;
        targetVel = 0;
        slew = motorSlew;
      }

      this.currentVelocity += (targetVel - this.currentVelocity) * slew;
      if (Math.abs(this.currentVelocity) < 0.0005 && targetVel === 0) {
        this.currentVelocity = 0;
      }

      const moving = Math.abs(this.currentVelocity) > 0.008 && this.length > 0;
      const targetGate = moving ? 1.0 : 0.0;
      this.outputGate += (targetGate - this.outputGate) * (moving ? gateAttack : gateRelease);

      let outSample = 0;
      if (this.length > 0 && this.outputGate > 0.0005) {
        // Gentle volume attenuation when scrubbing very fast to protect ears
        const speedAtten = Math.min(1.0, 1.0 / Math.max(1.0, Math.abs(this.currentVelocity) * 0.42));
        outSample = this.readTapeSample(this.playhead) * this.outputGain * this.outputGate * speedAtten;
      }

      outL[i] = outSample;
      if (outR) outR[i] = outSample;

      const absOut = Math.abs(outSample);
      if (absOut > this.meterPeak) this.meterPeak = absOut;
      this.meterSumSq += outSample * outSample;
      this.meterSamples++;

      if (this.length > 0 && this.currentVelocity !== 0) {
        this.playhead += this.currentVelocity;

        if (hasLoop) {
          if (this.playhead >= this.loopEnd) {
            this.playhead = this.loopStart + ((this.playhead - this.loopStart) % loopSpan);
          } else if (this.playhead < this.loopStart) {
            const under = (this.loopStart - this.playhead) % loopSpan;
            this.playhead = this.loopEnd - under;
          }
        } else {
          if (this.playhead >= this.length - 1) {
            this.playhead = this.length - 1;
            if (!this.wheelHeld && this.shuttleRate === null && this.mode === 'playing' && this.nominalRate > 0) {
              this.mode = 'stopped';
              this.currentVelocity = 0;
              reachedEnd = true;
            } else {
              this.currentVelocity = 0;
              this.coastVelocity = 0;
            }
          } else if (this.playhead <= 0) {
            this.playhead = 0;
            if (!this.wheelHeld && this.shuttleRate === null && this.mode === 'playing' && this.nominalRate < 0) {
              this.mode = 'stopped';
              this.currentVelocity = 0;
              reachedEnd = true;
            } else {
              this.currentVelocity = 0;
              this.coastVelocity = 0;
            }
          }
        }
      }
    }

    this.telemetryCounter += frameCount;
    this.emitTelemetry(reachedEnd);
    return true;
  }
}

registerProcessor('tape-processor', TapeProcessor);

import React, { useRef } from 'react';
import type { TransportMode } from '../audio/TapeEngine';
import { formatMemoNumber, formatTimecode } from '../storage/memoStore';

interface OledDisplayProps {
  memoNumber: number;
  title: string;
  mode: TransportMode;
  wheelHeld: boolean;
  shuttleRate: number | null;
  playhead: number;
  length: number;
  sampleRate: number;
  nominalRate: number;
  velocity: number;
  rms: number;
  peak: number;
  peaks: number[];
  loopEnabled: boolean;
  loopA: number | null;
  loopB: number | null;
  markers: number[];
  overdub: boolean;
  toast: string | null;
  onSeek: (sample: number) => void;
  onOpenMemos: () => void;
}

export const OledDisplay: React.FC<OledDisplayProps> = ({
  memoNumber,
  title,
  mode,
  wheelHeld,
  shuttleRate,
  playhead,
  length,
  sampleRate,
  nominalRate,
  velocity,
  rms,
  peak,
  peaks,
  loopEnabled,
  loopA,
  loopB,
  markers,
  overdub,
  toast,
  onSeek,
  onOpenMemos,
}) => {
  const waveRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);

  const currentSec = sampleRate > 0 ? playhead / sampleRate : 0;
  const totalSec = sampleRate > 0 ? length / sampleRate : 0;
  const progress = length > 0 ? Math.max(0, Math.min(1, playhead / length)) : 0;

  // Compute OLED transport status label
  let statusText = 'STOP';
  let statusTone: 'default' | 'rec' | 'play' | 'accent' = 'default';
  if (mode === 'recording') {
    statusText = overdub ? 'OVRDUB' : 'REC';
    statusTone = 'rec';
  } else if (wheelHeld) {
    statusText = Math.abs(velocity) > 0.08 ? 'SCRUB' : 'HOLD';
    statusTone = 'accent';
  } else if (shuttleRate !== null) {
    statusText = shuttleRate > 0 ? 'FFWD' : 'REW';
    statusTone = 'accent';
  } else if (mode === 'playing') {
    statusText = nominalRate < 0 ? 'REV' : 'PLAY';
    statusTone = 'play';
  }

  // Segmented VU meter (14 OLED segments)
  const segments = 14;
  const level = Math.min(1, Math.pow(Math.max(rms * 1.9, peak * 0.85), 0.65));
  const litSegments = Math.round(level * segments);

  const seekFromClientX = (clientX: number) => {
    if (!waveRef.current || length <= 0) return;
    const rect = waveRef.current.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    onSeek(Math.floor(frac * length));
  };

  const handlePointerDown = (e: React.PointerEvent) => {
    if (mode === 'recording' || length <= 0) return;
    draggingRef.current = true;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    seekFromClientX(e.clientX);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!draggingRef.current) return;
    seekFromClientX(e.clientX);
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  const displayRate = shuttleRate !== null ? shuttleRate : wheelHeld ? velocity : nominalRate;
  const rateLabel = `${displayRate >= 0 ? '' : '-'}${Math.abs(displayRate).toFixed(2)}×`;

  const loopAFrac = loopA !== null && length > 0 ? Math.max(0, Math.min(1, loopA / length)) : null;
  const loopBFrac = loopB !== null && length > 0 ? Math.max(0, Math.min(1, loopB / length)) : null;

  // Downsample peaks to 64 crisp OLED bars
  const barCount = 64;
  const bars: number[] = [];
  if (peaks.length > 0) {
    for (let i = 0; i < barCount; i++) {
      const idx = Math.floor((i / barCount) * peaks.length);
      bars.push(peaks[idx] ?? 0);
    }
  } else {
    for (let i = 0; i < barCount; i++) bars.push(0);
  }

  return (
    <div className="oled-bezel" aria-label="TP-7 OLED Display">
      <div className="oled-screen">
        {/* Top info bar */}
        <div className="oled-top-row">
          <button
            type="button"
            className="oled-memo-pill"
            onClick={onOpenMemos}
            title="Open Memo Library"
          >
            <span className="oled-memo-num">{formatMemoNumber(memoNumber)}</span>
            <span className="oled-memo-title">{title}</span>
          </button>

          <div className="oled-badges">
            {loopEnabled ? (
              <span className="oled-badge oled-badge--accent">A-B</span>
            ) : loopA !== null ? (
              <span className="oled-badge oled-badge--dim">A--</span>
            ) : null}
            <span className={`oled-badge oled-badge--${statusTone}`}>{statusText}</span>
          </div>
        </div>

        {/* Center timecode & rate */}
        <div className="oled-mid-row">
          <div className="oled-timecode">
            <span className="oled-time-main">{formatTimecode(currentSec)}</span>
            <span className="oled-time-total">/ {formatTimecode(totalSec)}</span>
          </div>
          <div className="oled-rate" title="Playback speed">
            {rateLabel}
          </div>
        </div>

        {/* Segmented OLED level meter */}
        <div className="oled-meter-row" aria-hidden="true">
          <span className="oled-meter-label">{mode === 'recording' ? 'IN' : 'OUT'}</span>
          <div className="oled-meter-bars">
            {Array.from({ length: segments }).map((_, i) => {
              const active = i < litSegments;
              const isHot = i >= segments - 2;
              return (
                <span
                  key={i}
                  className={`oled-meter-seg ${active ? (isHot ? 'is-hot' : 'is-lit') : ''}`}
                />
              );
            })}
          </div>
        </div>

        {/* Interactive waveform + loop + cue markers */}
        <div
          ref={waveRef}
          className="oled-wave"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          role="slider"
          aria-label="Tape position"
          aria-valuemin={0}
          aria-valuemax={Math.round(totalSec * 100)}
          aria-valuenow={Math.round(currentSec * 100)}
          tabIndex={0}
        >
          {/* Loop region highlight */}
          {loopEnabled && loopAFrac !== null && loopBFrac !== null && loopBFrac > loopAFrac && (
            <div
              className="oled-loop-region"
              style={{
                left: `${loopAFrac * 100}%`,
                width: `${(loopBFrac - loopAFrac) * 100}%`,
              }}
            />
          )}

          {/* Loop A / B pins */}
          {loopAFrac !== null && (
            <div className="oled-loop-pin oled-loop-pin--a" style={{ left: `${loopAFrac * 100}%` }} />
          )}
          {loopBFrac !== null && (
            <div className="oled-loop-pin oled-loop-pin--b" style={{ left: `${loopBFrac * 100}%` }} />
          )}

          {/* Cue markers */}
          {length > 0 &&
            markers.map((m, idx) => {
              const frac = Math.max(0, Math.min(1, m / length));
              return (
                <div
                  key={`${m}-${idx}`}
                  className="oled-cue-pin"
                  style={{ left: `${frac * 100}%` }}
                />
              );
            })}

          {/* Waveform bars */}
          <div className="oled-wave-bars">
            {bars.map((val, idx) => {
              const frac = idx / barCount;
              const passed = frac <= progress;
              const h = Math.max(10, Math.min(100, Math.round(Math.pow(val, 0.72) * 100)));
              return (
                <span
                  key={idx}
                  className={`oled-wave-bar ${passed ? 'is-passed' : ''}`}
                  style={{ height: `${h}%` }}
                />
              );
            })}
          </div>

          {/* Playhead line */}
          <div
            className={`oled-playhead ${mode === 'recording' ? 'is-rec' : ''}`}
            style={{ left: `${progress * 100}%` }}
          />
        </div>

        {/* Transient OLED Toast */}
        {toast && <div className="oled-toast">{toast}</div>}
      </div>
    </div>
  );
};

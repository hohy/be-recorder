import React, { useRef, useState } from 'react';

interface SideRockerProps {
  disabled?: boolean;
  onShuttleChange: (rate: number | null) => void;
  onDetent?: () => void;
}

/**
 * Iconic TP-7 left-edge aluminum rocker paddle for REW / FFWD.
 * Tap/hold top = Rewind (-3x), bottom = Fast-Forward (+3x).
 * Drag vertically while holding to smoothly modulate shuttle speed (-6x .. +6x).
 */
export const SideRocker: React.FC<SideRockerProps> = ({ disabled, onShuttleChange, onDetent }) => {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const pointerIdRef = useRef<number | null>(null);
  const [tilt, setTilt] = useState<number>(0); // -1 (top/REW) to +1 (bottom/FF)

  const computeRate = (clientY: number) => {
    if (!trackRef.current) return { tiltVal: 0, rate: 0 };
    const rect = trackRef.current.getBoundingClientRect();
    const rel = ((clientY - rect.top) / rect.height) * 2 - 1; // -1 at top, +1 at bottom
    const clamped = Math.max(-1, Math.min(1, rel));

    if (Math.abs(clamped) < 0.14) {
      return { tiltVal: clamped * 0.4, rate: 0 };
    }
    // Non-linear musical shuttle curve: gentle near center, up to 6x at ends
    const sign = clamped > 0 ? 1 : -1;
    const mag = (Math.abs(clamped) - 0.14) / 0.86;
    const rate = sign * (1.5 + mag * mag * 4.5);
    return { tiltVal: clamped, rate };
  };

  const handlePointerDown = (e: React.PointerEvent) => {
    if (disabled) return;
    e.preventDefault();
    pointerIdRef.current = e.pointerId;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    onDetent?.();
    const { tiltVal, rate } = computeRate(e.clientY);
    setTilt(tiltVal);
    onShuttleChange(rate === 0 ? (tiltVal < 0 ? -2.5 : 2.5) : rate);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (pointerIdRef.current !== e.pointerId) return;
    e.preventDefault();
    const { tiltVal, rate } = computeRate(e.clientY);
    setTilt(tiltVal);
    onShuttleChange(rate);
  };

  const finish = (e: React.PointerEvent) => {
    if (pointerIdRef.current !== e.pointerId) return;
    pointerIdRef.current = null;
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    setTilt(0);
    onShuttleChange(null);
  };

  return (
    <div className="rocker-column" aria-label="Fast-forward and Rewind Rocker">
      <div
        ref={trackRef}
        className={`side-rocker ${disabled ? 'is-disabled' : ''} ${
          tilt < -0.15 ? 'is-rew' : tilt > 0.15 ? 'is-ff' : ''
        }`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finish}
        onPointerCancel={finish}
        style={{
          transform: `perspective(180px) rotateX(${(-tilt * 10).toFixed(1)}deg)`,
        }}
        title="Hold top to Rewind, bottom to Fast-Forward, or slide to vary shuttle speed"
      >
        <span className="rocker-icon rocker-icon--top">▲</span>
        <span className="rocker-label">REW</span>
        <span className="rocker-pivot" />
        <span className="rocker-label">FF</span>
        <span className="rocker-icon rocker-icon--bot">▼</span>
      </div>
    </div>
  );
};

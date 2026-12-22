import React, { useEffect, useRef } from 'react';
import type { TransportMode } from '../audio/TapeEngine';

/**
 * 1.8 seconds per full 360-degree revolution (~33 1/3 RPM),
 * giving tactile thumb-scrub precision and realistic visual motion.
 */
export const SECONDS_PER_REV = 1.8;

interface TapeReelProps {
  playheadRef: React.MutableRefObject<number>;
  velocityRef: React.MutableRefObject<number>;
  sampleRate: number;
  mode: TransportMode;
  wheelHeld: boolean;
  loopEnabled: boolean;
  hasAudio: boolean;
  onWheelDown: () => void;
  onWheelDelta: (deltaSamples: number) => void;
  onWheelUp: (releaseVelocity: number) => void;
}

export const TapeReel: React.FC<TapeReelProps> = ({
  playheadRef,
  velocityRef,
  sampleRate,
  mode,
  wheelHeld,
  loopEnabled,
  hasAudio,
  onWheelDown,
  onWheelDelta,
  onWheelUp,
}) => {
  const outerRef = useRef<HTMLDivElement | null>(null);
  const discRef = useRef<HTMLDivElement | null>(null);

  // Pointer tracking state for smooth continuous angular scrubbing
  const activePointerId = useRef<number | null>(null);
  const lastAngleRef = useRef<number>(0);
  const visualAngleRef = useRef<number>(0);
  const lastTimeRef = useRef<number>(0);
  const smoothedVelRef = useRef<number>(0);

  // 60/120fps visual animation directly syncing aluminum platter angle to tape playhead
  useEffect(() => {
    let rafId = 0;
    let lastFrameTime = performance.now();

    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - lastFrameTime) / 1000);
      lastFrameTime = now;

      if (activePointerId.current === null) {
        // Interpolate smoothly between telemetry updates using current velocity
        const vel = velocityRef.current;
        if (Math.abs(vel) > 0.002) {
          const degPerSec = (360 / SECONDS_PER_REV) * vel;
          visualAngleRef.current += degPerSec * dt;
        } else {
          // Gently lock to exact playhead angle when stationary
          const targetDeg = ((playheadRef.current / Math.max(1, sampleRate)) / SECONDS_PER_REV) * 360;
          const diff = targetDeg - visualAngleRef.current;
          if (Math.abs(diff) > 0.05 && Math.abs(diff) < 720) {
            visualAngleRef.current += diff * 0.25;
          } else if (Math.abs(diff) >= 720) {
            visualAngleRef.current = targetDeg;
          }
        }
      }

      if (discRef.current) {
        discRef.current.style.transform = `rotate(${visualAngleRef.current.toFixed(2)}deg)`;
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [playheadRef, velocityRef, sampleRate]);

  const getPointerAngle = (clientX: number, clientY: number): number => {
    if (!outerRef.current) return 0;
    const rect = outerRef.current.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    return Math.atan2(clientY - cy, clientX - cx);
  };

  const handlePointerDown = (e: React.PointerEvent) => {
    if (mode === 'recording') return;
    e.preventDefault();
    activePointerId.current = e.pointerId;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);

    lastAngleRef.current = getPointerAngle(e.clientX, e.clientY);
    lastTimeRef.current = performance.now();
    smoothedVelRef.current = 0;

    onWheelDown();
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (activePointerId.current !== e.pointerId) return;
    e.preventDefault();

    const now = performance.now();
    const angle = getPointerAngle(e.clientX, e.clientY);
    let deltaRad = angle - lastAngleRef.current;

    // Unwrap -PI / +PI wraparound smoothly
    if (deltaRad > Math.PI) deltaRad -= 2 * Math.PI;
    if (deltaRad < -Math.PI) deltaRad += 2 * Math.PI;

    lastAngleRef.current = angle;

    // Update disc angle immediately for zero-latency tactile feel
    const deltaDeg = (deltaRad * 180) / Math.PI;
    visualAngleRef.current += deltaDeg;

    if (hasAudio && Math.abs(deltaRad) > 0.0001) {
      const deltaSec = (deltaRad / (2 * Math.PI)) * SECONDS_PER_REV;
      const deltaSamples = deltaSec * sampleRate;
      onWheelDelta(deltaSamples);

      const dt = Math.max(0.004, (now - lastTimeRef.current) / 1000);
      const instantVel = deltaSec / dt; // Tape playback rate multiplier
      smoothedVelRef.current = smoothedVelRef.current * 0.55 + instantVel * 0.45;
    }

    lastTimeRef.current = now;
  };

  const finishPointer = (e: React.PointerEvent) => {
    if (activePointerId.current !== e.pointerId) return;
    activePointerId.current = null;
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }

    // If user held still before lifting, kill residual release velocity
    const idleMs = performance.now() - lastTimeRef.current;
    const releaseVel = idleMs > 65 ? 0 : smoothedVelRef.current;
    onWheelUp(releaseVel);
  };

  return (
    <div className="reel-stage">
      <div
        ref={outerRef}
        className={`reel-well ${mode === 'recording' ? 'is-recording' : ''} ${
          wheelHeld ? 'is-held' : ''
        } ${loopEnabled ? 'is-loop' : ''}`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishPointer}
        onPointerCancel={finishPointer}
        role="application"
        aria-label="Motorized Tape Reel — touch to brake, drag circularly to scrub"
      >
        {/* Subtle machined ring glow inside recessed well */}
        <div className="reel-ring-glow" />

        {/* Rotating brushed aluminum platter */}
        <div ref={discRef} className="reel-disc">
          <div className="reel-sheen" />
          <div className="reel-grooves" />

          {/* Iconic TP-7 machined finger dimple / alignment index */}
          <div className="reel-dimple" />

          {/* Center precision spindle hub */}
          <div className="reel-hub">
            <div className="reel-hub-dot" />
          </div>
        </div>
      </div>

      {/* Subtle hint under reel when empty or stopped */}
      <div className="reel-caption">
        {mode === 'recording'
          ? 'RECORDING TO TAPE'
          : wheelHeld
            ? 'DRAG TO SCRUB · RELEASE TO RESUME'
            : hasAudio
              ? 'HOLD REEL TO BRAKE · SPIN TO SCRUB'
              : 'PRESS ● TO RECORD'}
      </div>
    </div>
  );
};

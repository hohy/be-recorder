/**
 * Synthesizes subtle Teenage Engineering-style mechanical tactile clicks
 * to compensate for iOS Safari lacking the Web Vibration API.
 */
export type ClickKind = 'key' | 'rec' | 'stop' | 'tick' | 'detent';

export function playMechanicalClick(ctx: AudioContext | null, kind: ClickKind = 'key', enabled = true): void {
  if (!enabled || !ctx || ctx.state !== 'running') return;

  const now = ctx.currentTime;

  // Short filtered noise burst + crisp resonant ping
  const duration = kind === 'detent' ? 0.012 : kind === 'tick' ? 0.01 : 0.022;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  const filter = ctx.createBiquadFilter();

  filter.type = 'bandpass';
  filter.Q.value = kind === 'detent' ? 3.5 : 2.2;

  switch (kind) {
    case 'rec':
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(1150, now);
      osc.frequency.exponentialRampToValueAtTime(420, now + duration);
      filter.frequency.value = 1400;
      gain.gain.setValueAtTime(0.08, now);
      break;
    case 'stop':
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(680, now);
      osc.frequency.exponentialRampToValueAtTime(190, now + duration);
      filter.frequency.value = 900;
      gain.gain.setValueAtTime(0.075, now);
      break;
    case 'detent':
      osc.type = 'sine';
      osc.frequency.setValueAtTime(2200, now);
      osc.frequency.exponentialRampToValueAtTime(900, now + duration);
      filter.frequency.value = 2000;
      gain.gain.setValueAtTime(0.035, now);
      break;
    case 'tick':
      osc.type = 'sine';
      osc.frequency.setValueAtTime(1800, now);
      osc.frequency.exponentialRampToValueAtTime(650, now + duration);
      filter.frequency.value = 1700;
      gain.gain.setValueAtTime(0.028, now);
      break;
    default:
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(1450, now);
      osc.frequency.exponentialRampToValueAtTime(360, now + duration);
      filter.frequency.value = 1600;
      gain.gain.setValueAtTime(0.065, now);
      break;
  }

  gain.gain.exponentialRampToValueAtTime(0.0008, now + duration);

  osc.connect(filter);
  filter.connect(gain);
  gain.connect(ctx.destination);

  osc.start(now);
  osc.stop(now + duration + 0.005);
}

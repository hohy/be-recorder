/**
 * Synthesizes an 8-second Teenage Engineering OP-1 / field-style warm tape loop
 * (lo-fi electric keys, sub bass, crisp pocket percussion, subtle tape hiss)
 * so users can test spinning, scrubbing, varispeed, reverse, and looping immediately.
 */
export function generateDemoTape(sampleRate = 48000): Float32Array {
  const bpm = 120;
  const beatDur = 60 / bpm; // 0.5s per beat
  const totalBeats = 16; // 4 bars = 8.0 seconds
  const length = Math.floor(totalBeats * beatDur * sampleRate);
  const out = new Float32Array(length);

  // 4-bar lush minor-9th chord progression (Dm9 -> Gm9 -> Bbmaj7 -> A7alt)
  const chords = [
    [293.66, 349.23, 440.0, 523.25, 659.25], // Dm9
    [392.0, 466.16, 587.33, 698.46, 880.0], // Gm9
    [233.08, 293.66, 349.23, 440.0, 587.33], // Bbmaj7
    [220.0, 277.18, 329.63, 392.0, 523.25], // A7#9
  ];
  const bassNotes = [73.42, 98.0, 58.27, 55.0]; // D2, G2, Bb1, A1

  // Deterministic pseudo-random for crisp hi-hat/snare/tape texture
  let rng = 0x1234567;
  const nextNoise = () => {
    rng = (rng * 1664525 + 1013904223) >>> 0;
    return (rng / 0xffffffff) * 2 - 1;
  };

  // Precompute phases
  const barSamples = Math.floor(4 * beatDur * sampleRate);
  const stepSamples = Math.floor(0.25 * beatDur * sampleRate); // 16th notes

  for (let i = 0; i < length; i++) {
    const t = i / sampleRate;
    const barIdx = Math.min(3, Math.floor(i / barSamples));
    const barPos = (i % barSamples) / sampleRate;
    const stepIdx = Math.floor(i / stepSamples) % 16;
    const stepPos = (i % stepSamples) / sampleRate;

    // Gentle analog wow/flutter
    const wow = 1 + 0.0022 * Math.sin(2 * Math.PI * 0.65 * t) + 0.0008 * Math.sin(2 * Math.PI * 5.2 * t);

    // 1. Warm Rhodes-style electric piano chords (triggered on bar start & beat 2.5)
    let chordEnv = 0;
    if (barPos < 1.25) {
      chordEnv = Math.min(1, barPos / 0.015) * Math.exp(-barPos * 1.9);
    } else {
      const p2 = barPos - 1.25;
      chordEnv = Math.min(1, p2 / 0.015) * Math.exp(-p2 * 2.4) * 0.8;
    }

    let keys = 0;
    const chord = chords[barIdx];
    for (let c = 0; c < chord.length; c++) {
      const f = chord[c] * wow;
      const fundamental = Math.sin(2 * Math.PI * f * t);
      const tine = Math.sin(2 * Math.PI * f * 3.0 * t) * Math.exp(-barPos * 9) * 0.18;
      keys += (fundamental + tine) * 0.11;
    }
    keys *= chordEnv;

    // 2. Plucky OP-1 sine/triangle arpeggio on 8th/16th steps
    const arpPattern = [0, -1, 2, 4, 1, -1, 3, 2, 0, 2, -1, 4, 3, 2, 1, -1];
    const arpNote = arpPattern[stepIdx];
    let arp = 0;
    if (arpNote >= 0) {
      const f = chord[arpNote % chord.length] * 2 * wow;
      const aEnv = Math.min(1, stepPos / 0.003) * Math.exp(-stepPos * 14);
      arp = Math.sin(2 * Math.PI * f * t) * aEnv * 0.11;
    }

    // 3. Round analog sub bass
    const bassHit = stepIdx === 0 || stepIdx === 6 || stepIdx === 10;
    const bassFreq = bassNotes[barIdx] * wow;
    const bassBeatStart = stepIdx < 6 ? 0 : stepIdx < 10 ? 6 : 10;
    const bassAge = (i - (barIdx * barSamples + bassBeatStart * stepSamples)) / sampleRate;
    const bassEnv = bassAge >= 0 ? Math.min(1, bassAge / 0.008) * Math.exp(-bassAge * 2.8) : 0;
    const bass =
      (Math.sin(2 * Math.PI * bassFreq * t) + 0.25 * Math.sin(2 * Math.PI * bassFreq * 2 * t)) *
      bassEnv *
      (bassHit ? 0.34 : 0.32);

    // 4. Punchy pocket-operator drums
    let drums = 0;
    // Kick on 0, 7, 10
    if (stepIdx === 0 || stepIdx === 7 || stepIdx === 10) {
      const kEnv = Math.exp(-stepPos * 22);
      const kFreq = 46 + 130 * Math.exp(-stepPos * 42);
      drums += Math.sin(2 * Math.PI * kFreq * stepPos) * kEnv * 0.44;
    }
    // Crisp snappy snare/rim on 4 and 12
    if (stepIdx === 4 || stepIdx === 12) {
      const sEnv = Math.exp(-stepPos * 26);
      const tone = Math.sin(2 * Math.PI * 195 * stepPos) * Math.exp(-stepPos * 35);
      drums += (nextNoise() * 0.32 + tone * 0.26) * sEnv;
    }
    // Tight hi-hat on offbeats / 16ths
    const hatAccent = stepIdx % 2 === 1 ? 0.11 : 0.055;
    const hEnv = Math.exp(-stepPos * (stepIdx === 14 ? 22 : 65));
    drums += nextNoise() * hatAccent * hEnv;

    // Subtle warm tape floor & saturation
    const hiss = nextNoise() * 0.0025;
    const mix = keys + arp + bass + drums + hiss;

    // Smooth fade-in/out at exact loop edges (64 samples) for zero click looping
    let edgeEnv = 1;
    if (i < 64) edgeEnv = i / 64;
    else if (i > length - 64) edgeEnv = (length - i) / 64;

    out[i] = Math.tanh(mix * 1.12) * 0.84 * edgeEnv;
  }

  return out;
}

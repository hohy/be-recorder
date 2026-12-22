# TP-7 Web Field Recorder (`be-recorder`)

A Teenage Engineering TP-7 inspired progressive web app (PWA) designed for iPhone Safari and desktop browsers, powered by a custom `AudioWorklet` virtual tape engine.

**Live App:** https://hohy.github.io/be-recorder/

## Features

- **Motorized Tape Reel**: Touch and hold to brake/pause, spin circularly to scrub/scratch audio forward and backward in real time, flick to coast.
- **Left Aluminum Rocker**: Hold or drag vertically to rewind / fast-forward up to `±6×`.
- **Varispeed Playback**: Analog pitch-linked tape speed presets (`-1×`, `0.5×`, `0.75×`, `1×`, `1.25×`, `1.5×`, `2×`) plus a continuous fine varispeed slider (`-2×` to `+2×`).
- **Live Recording & Overdub**: Uncompressed PCM capture from iPhone/browser microphone with soft-clip saturation, real-time OLED metering, live waveform drawing, and optional sound-on-sound overdubbing.
- **Sample-Accurate A–B Looping & Cue Markers**: Seamless crossfaded looping and instant cue-point jumping.
- **Offline Memo Library & WAV Export**: Persistent IndexedDB storage, audio file import, 16-bit WAV export/iOS Web Share Sheet, and a built-in lo-fi demo loop (`000 FIELD DEMO`).

## Development

```bash
npm install
npm run dev
```

## Build

```bash
npm run typecheck && npm run build
```

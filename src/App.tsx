import { useCallback, useEffect, useRef, useState } from 'react';
import { TapeEngine, type TapeTelemetry, type TransportMode } from './audio/TapeEngine';
import { generateDemoTape } from './audio/demoTape';
import { computePeaks, shareOrDownloadWav } from './audio/wav';
import {
  deleteMemo,
  formatMemoNumber,
  getMemo,
  listMemos,
  saveMemo,
  updateMemoMeta,
  type MemoMeta,
} from './storage/memoStore';
import { OledDisplay } from './components/OledDisplay';
import { TapeReel } from './components/TapeReel';
import { SideRocker } from './components/SideRocker';
import { MemoDrawer } from './components/MemoDrawer';

const SPEED_PRESETS = [-1, 0.5, 0.75, 1, 1.25, 1.5, 2];

function createId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `memo-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function App() {
  const engineRef = useRef<TapeEngine | null>(null);
  if (!engineRef.current) {
    engineRef.current = new TapeEngine();
  }

  // Mutable refs for 60/120fps TapeReel animation without React re-render overhead
  const playheadRef = useRef(0);
  const velocityRef = useRef(0);
  const loadedSamplesRef = useRef<Float32Array | null>(null);
  const loadedToWorkletRef = useRef(false);
  const activeMemoRef = useRef<MemoMeta | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  // Core UI state
  const [memos, setMemos] = useState<MemoMeta[]>([]);
  const [activeMemo, setActiveMemo] = useState<MemoMeta | null>(null);
  const [mode, setMode] = useState<TransportMode>('stopped');
  const [wheelHeld, setWheelHeld] = useState(false);
  const [shuttleRate, setShuttleRate] = useState<number | null>(null);
  const [playhead, setPlayhead] = useState(0);
  const [length, setLength] = useState(0);
  const [sampleRate, setSampleRate] = useState(48000);
  const [velocity, setVelocity] = useState(0);
  const [rms, setRms] = useState(0);
  const [peak, setPeak] = useState(0);
  const [peaks, setPeaks] = useState<number[]>([]);

  // Deck controls
  const [nominalRate, setNominalRate] = useState(1.0);
  const [speedPanelOpen, setSpeedPanelOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [overdub, setOverdub] = useState(false);
  const [outputGain, setOutputGain] = useState(0.9);
  const [inputGain, setInputGain] = useState(1.1);
  const [monitorInput, setMonitorInput] = useState(false);
  const [clicksEnabled, setClicksEnabled] = useState(true);

  // Loop & Cue markers
  const [loopA, setLoopA] = useState<number | null>(null);
  const [loopB, setLoopB] = useState<number | null>(null);
  const [loopEnabled, setLoopEnabled] = useState(false);
  const [markers, setMarkers] = useState<number[]>([]);

  // Transient OLED toast & mic error banner
  const [toast, setToast] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const showToast = useCallback((msg: string, ms = 1400) => {
    setToast(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, ms);
  }, []);

  const nextMemoNumber = useCallback((list: MemoMeta[]): number => {
    const maxNum = list.reduce((acc, m) => Math.max(acc, m.number), 0);
    return maxNum + 1;
  }, []);

  // Load memo metadata & samples into state (lazy-pushing to AudioWorklet once audio unlocks)
  const applyLoadedMemo = useCallback(
    async (meta: MemoMeta, samples: Float32Array, pushImmediatelyIfReady = true) => {
      activeMemoRef.current = meta;
      loadedSamplesRef.current = samples;
      loadedToWorkletRef.current = false;

      setActiveMemo(meta);
      setLength(samples.length);
      setSampleRate(meta.sampleRate);
      setPlayhead(0);
      playheadRef.current = 0;
      velocityRef.current = 0;
      setVelocity(0);
      setPeaks(meta.peaks.length ? meta.peaks : computePeaks(samples, 160));
      setMarkers(meta.markers ?? []);
      setLoopEnabled(meta.loopEnabled);
      setLoopA(meta.loopEnabled ? meta.loopStart : null);
      setLoopB(meta.loopEnabled ? meta.loopEnd : null);

      const engine = engineRef.current!;
      if (pushImmediatelyIfReady && engine.isInitialized) {
        await engine.loadBuffer(samples, {
          playhead: 0,
          loopEnabled: meta.loopEnabled,
          loopStart: meta.loopStart,
          loopEnd: meta.loopEnd,
        });
        engine.setRate(nominalRate);
        engine.setGains({ inputGain, outputGain, monitorInput });
        loadedToWorkletRef.current = true;
      }
    },
    [inputGain, monitorInput, nominalRate, outputGain]
  );

  // Ensure AudioContext is unlocked on user gesture and active buffer is loaded into AudioWorklet
  const ensureAudioReady = useCallback(async () => {
    const engine = engineRef.current!;
    await engine.ensureInitialized();
    engine.setGains({ inputGain, outputGain, monitorInput });
    engine.setRate(nominalRate);

    if (!loadedToWorkletRef.current && loadedSamplesRef.current) {
      const meta = activeMemoRef.current;
      await engine.loadBuffer(loadedSamplesRef.current, {
        playhead: playheadRef.current,
        loopEnabled: meta?.loopEnabled ?? false,
        loopStart: meta?.loopStart ?? 0,
        loopEnd: meta?.loopEnd ?? 0,
      });
      loadedToWorkletRef.current = true;
    }
  }, [inputGain, monitorInput, nominalRate, outputGain]);

  // Seed or load memos from IndexedDB on startup
  useEffect(() => {
    let cancelled = false;

    const bootstrap = async () => {
      try {
        let existing = await listMemos();
        if (existing.length === 0) {
          const sr = 48000;
          const demoSamples = generateDemoTape(sr);
          const demoMeta: MemoMeta = {
            id: createId(),
            number: 0,
            title: 'FIELD DEMO',
            createdAt: Date.now(),
            updatedAt: Date.now(),
            duration: demoSamples.length / sr,
            sampleRate: sr,
            length: demoSamples.length,
            markers: [Math.floor(sr * 2), Math.floor(sr * 4), Math.floor(sr * 6)],
            loopEnabled: true,
            loopStart: 0,
            loopEnd: demoSamples.length,
            peaks: computePeaks(demoSamples, 160),
            isDemo: true,
          };
          await saveMemo(demoMeta, demoSamples);
          existing = [demoMeta];
        }

        if (cancelled) return;
        setMemos(existing);

        const first = await getMemo(existing[0].id);
        if (first && !cancelled) {
          await applyLoadedMemo(first.meta, first.samples, false);
        }
      } catch (err) {
        console.error('Failed to load IndexedDB memos:', err);
        if (!cancelled) {
          // Graceful in-memory fallback if IndexedDB is blocked
          const sr = 48000;
          const demoSamples = generateDemoTape(sr);
          const demoMeta: MemoMeta = {
            id: 'mem-demo',
            number: 0,
            title: 'FIELD DEMO',
            createdAt: Date.now(),
            updatedAt: Date.now(),
            duration: demoSamples.length / sr,
            sampleRate: sr,
            length: demoSamples.length,
            markers: [Math.floor(sr * 2), Math.floor(sr * 4), Math.floor(sr * 6)],
            loopEnabled: true,
            loopStart: 0,
            loopEnd: demoSamples.length,
            peaks: computePeaks(demoSamples, 160),
            isDemo: true,
          };
          setMemos([demoMeta]);
          await applyLoadedMemo(demoMeta, demoSamples, false);
        }
      }
    };

    void bootstrap();
    return () => {
      cancelled = true;
    };
  }, [applyLoadedMemo]);

  // Subscribe to worklet telemetry and live recording waveforms
  useEffect(() => {
    const engine = engineRef.current!;

    const unsubTelemetry = engine.onTelemetry((t: TapeTelemetry) => {
      playheadRef.current = t.playhead;
      velocityRef.current = t.velocity;
      setPlayhead(t.playhead);
      setLength(t.length);
      setSampleRate(t.sampleRate);
      setVelocity(t.velocity);
      setRms(t.rms);
      setPeak(t.peak);
      setMode(t.mode);
      setWheelHeld(t.wheelHeld);
    });

    const unsubWave = engine.onWaveform((livePeaks) => {
      setPeaks(Array.from(livePeaks));
    });

    return () => {
      unsubTelemetry();
      unsubWave();
    };
  }, []);

  // Persist recorded buffer from AudioWorklet to IndexedDB
  const persistCurrentRecording = useCallback(async () => {
    const engine = engineRef.current!;
    const exported = await engine.exportBuffer();
    if (exported.length <= 0) return;

    const current = activeMemoRef.current;
    const now = Date.now();
    const peakArr = Array.from(exported.peaks);
    const meta: MemoMeta = current
      ? {
          ...current,
          updatedAt: now,
          duration: exported.length / exported.sampleRate,
          sampleRate: exported.sampleRate,
          length: exported.length,
          peaks: peakArr,
          isDemo: false,
        }
      : {
          id: createId(),
          number: nextMemoNumber(memos),
          title: `MEMO ${formatMemoNumber(nextMemoNumber(memos))}`,
          createdAt: now,
          updatedAt: now,
          duration: exported.length / exported.sampleRate,
          sampleRate: exported.sampleRate,
          length: exported.length,
          markers: [],
          loopEnabled: false,
          loopStart: 0,
          loopEnd: 0,
          peaks: peakArr,
        };

    loadedSamplesRef.current = exported.samples;
    activeMemoRef.current = meta;
    setActiveMemo(meta);
    setPeaks(peakArr);

    try {
      await saveMemo(meta, exported.samples);
      const updatedList = await listMemos();
      setMemos(updatedList);
      showToast('TAPE SAVED');
    } catch (err) {
      console.error('Failed to save memo:', err);
      showToast('SAVE ERR');
    }
  }, [memos, nextMemoNumber, showToast]);

  // Transport actions
  const handlePlayToggle = useCallback(async () => {
    setErrorMsg(null);
    await ensureAudioReady();
    const engine = engineRef.current!;
    engine.click('key');

    if (mode === 'recording') {
      engine.pause();
      await persistCurrentRecording();
      return;
    }

    if (mode === 'playing') {
      engine.pause();
      showToast('PAUSE');
    } else {
      if (length <= 0) {
        showToast('EMPTY TAPE');
        return;
      }
      await engine.play();
    }
  }, [ensureAudioReady, length, mode, persistCurrentRecording, showToast]);

  const handleStop = useCallback(async () => {
    setErrorMsg(null);
    const engine = engineRef.current!;
    if (engine.isInitialized) engine.click('stop');

    if (mode === 'recording') {
      engine.stop(false);
      await persistCurrentRecording();
      return;
    }

    // If already stopped, pressing Stop again rewinds to loopStart or 00:00.00
    const rewind = mode === 'stopped';
    if (engine.isInitialized) {
      engine.stop(rewind);
    }
    if (rewind) {
      const target = loopEnabled && loopA !== null ? loopA : 0;
      playheadRef.current = target;
      setPlayhead(target);
      showToast(loopEnabled ? 'TO LOOP A' : 'REWIND 00:00');
    }
  }, [loopA, loopEnabled, mode, persistCurrentRecording, showToast]);

  const handleRecordToggle = useCallback(async () => {
    setErrorMsg(null);
    const engine = engineRef.current!;

    if (mode === 'recording') {
      engine.click('stop');
      engine.stop(false);
      await persistCurrentRecording();
      return;
    }

    try {
      await ensureAudioReady();
      engine.click('rec');

      const shouldFresh =
        !overdub &&
        (activeMemoRef.current?.isDemo || (loadedSamplesRef.current && loadedSamplesRef.current.length > 0));

      if (shouldFresh) {
        const num = nextMemoNumber(memos);
        const now = Date.now();
        const freshMeta: MemoMeta = {
          id: createId(),
          number: num,
          title: `MEMO ${formatMemoNumber(num)}`,
          createdAt: now,
          updatedAt: now,
          duration: 0,
          sampleRate: engine.sampleRate,
          length: 0,
          markers: [],
          loopEnabled: false,
          loopStart: 0,
          loopEnd: 0,
          peaks: [],
        };
        activeMemoRef.current = freshMeta;
        loadedSamplesRef.current = new Float32Array(0);
        loadedToWorkletRef.current = true;
        setActiveMemo(freshMeta);
        setMarkers([]);
        setLoopA(null);
        setLoopB(null);
        setLoopEnabled(false);
        setPeaks([]);
        await engine.startRecording({ fresh: true, overdub: false });
        showToast(`REC ${formatMemoNumber(num)}`);
      } else {
        await engine.startRecording({ fresh: length === 0, overdub: overdub && length > 0 });
        showToast(overdub && length > 0 ? 'OVERDUB REC' : 'REC');
      }
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Microphone access denied. Check Safari microphone permissions.';
      setErrorMsg(msg);
      showToast('MIC BLOCKED', 2200);
    }
  }, [ensureAudioReady, length, memos, mode, nextMemoNumber, overdub, persistCurrentRecording, showToast]);

  // Speed & Varispeed
  const handleChangeRate = useCallback(
    async (rate: number) => {
      const snapped = Math.abs(rate - 1) < 0.03 ? 1 : Number(rate.toFixed(2));
      setNominalRate(snapped);
      const engine = engineRef.current!;
      if (engine.isInitialized) {
        engine.click('detent');
        engine.setRate(snapped);
      }
      showToast(`SPEED ${snapped.toFixed(2)}×`);
    },
    [showToast]
  );

  // A-B Loop button state machine: Off -> A set -> A-B active -> Off
  const handleLoopButton = useCallback(async () => {
    if (length <= 0 || mode === 'recording') {
      showToast('NO TAPE');
      return;
    }
    await ensureAudioReady();
    const engine = engineRef.current!;
    engine.click('key');

    const pos = Math.floor(playheadRef.current);

    if (loopEnabled) {
      setLoopEnabled(false);
      setLoopA(null);
      setLoopB(null);
      engine.setLoop(false, 0, 0);
      if (activeMemoRef.current) {
        void updateMemoMeta(activeMemoRef.current.id, {
          loopEnabled: false,
          loopStart: 0,
          loopEnd: 0,
        });
      }
      showToast('LOOP OFF');
    } else if (loopA === null) {
      setLoopA(pos);
      setLoopB(null);
      showToast('LOOP A SET');
    } else {
      const minSpan = Math.floor(sampleRate * 0.15);
      let start = Math.min(loopA, pos);
      let end = Math.max(loopA, pos);
      if (end - start < minSpan) {
        end = Math.min(length, start + Math.floor(sampleRate * 1.0));
      }
      setLoopA(start);
      setLoopB(end);
      setLoopEnabled(true);
      engine.setLoop(true, start, end);
      if (activeMemoRef.current) {
        void updateMemoMeta(activeMemoRef.current.id, {
          loopEnabled: true,
          loopStart: start,
          loopEnd: end,
        });
      }
      showToast('LOOP A-B ON');
    }
  }, [ensureAudioReady, length, loopA, loopEnabled, mode, sampleRate, showToast]);

  // Cue markers
  const handleDropCue = useCallback(async () => {
    if (length <= 0) return;
    await ensureAudioReady();
    const engine = engineRef.current!;
    engine.click('detent');

    const pos = Math.floor(playheadRef.current);
    const next = [...markers, pos].sort((a, b) => a - b);
    setMarkers(next);
    if (activeMemoRef.current) {
      activeMemoRef.current = { ...activeMemoRef.current, markers: next };
      void updateMemoMeta(activeMemoRef.current.id, { markers: next });
    }
    showToast(`CUE #${next.length}`);
  }, [ensureAudioReady, length, markers, showToast]);

  const handleJumpNextCue = useCallback(async () => {
    if (length <= 0 || mode === 'recording') return;
    await ensureAudioReady();
    const engine = engineRef.current!;
    engine.click('detent');

    if (markers.length === 0) {
      engine.seek(0);
      playheadRef.current = 0;
      setPlayhead(0);
      showToast('START 00:00');
      return;
    }

    const cur = playheadRef.current;
    const nextMarker = markers.find((m) => m > cur + sampleRate * 0.08) ?? markers[0];
    engine.seek(nextMarker);
    playheadRef.current = nextMarker;
    setPlayhead(nextMarker);
    const idx = markers.indexOf(nextMarker) + 1;
    showToast(`CUE #${idx}`);
  }, [ensureAudioReady, length, markers, mode, sampleRate, showToast]);

  // Seek from OLED waveform
  const handleSeek = useCallback(
    async (sample: number) => {
      if (mode === 'recording') return;
      await ensureAudioReady();
      engineRef.current!.seek(sample);
      playheadRef.current = sample;
      setPlayhead(sample);
    },
    [ensureAudioReady, mode]
  );

  // Tape reel touch/scrub handlers
  const handleWheelDown = useCallback(() => {
    void (async () => {
      await ensureAudioReady();
      engineRef.current!.wheelDown();
    })();
  }, [ensureAudioReady]);

  const handleWheelDelta = useCallback((deltaSamples: number) => {
    engineRef.current!.wheelDelta(deltaSamples);
  }, []);

  const handleWheelUp = useCallback((releaseVelocity: number) => {
    engineRef.current!.wheelUp(releaseVelocity);
  }, []);

  // Left side rocker shuttle handler
  const handleShuttleChange = useCallback(
    (rate: number | null) => {
      setShuttleRate(rate);
      if (rate !== null) {
        void (async () => {
          await ensureAudioReady();
          engineRef.current!.setShuttle(rate);
        })();
      } else {
        engineRef.current!.setShuttle(null);
      }
    },
    [ensureAudioReady]
  );

  // Right side +/- volume (or speed step when speed panel open)
  const handleStepPlus = useCallback(async () => {
    await ensureAudioReady();
    const engine = engineRef.current!;
    engine.click('tick');
    if (speedPanelOpen) {
      const next = Math.min(2.0, Number((nominalRate + 0.05).toFixed(2)));
      setNominalRate(next);
      engine.setRate(next);
      showToast(`SPEED ${next.toFixed(2)}×`);
    } else {
      const next = Math.min(1.5, Number((outputGain + 0.1).toFixed(2)));
      setOutputGain(next);
      engine.setGains({ outputGain: next });
      showToast(`VOL ${Math.round((next / 1.5) * 100)}%`);
    }
  }, [ensureAudioReady, nominalRate, outputGain, showToast, speedPanelOpen]);

  const handleStepMinus = useCallback(async () => {
    await ensureAudioReady();
    const engine = engineRef.current!;
    engine.click('tick');
    if (speedPanelOpen) {
      const next = Math.max(-2.0, Number((nominalRate - 0.05).toFixed(2)));
      const safe = Math.abs(next) < 0.1 ? (nominalRate > 0 ? -0.25 : 0.25) : next;
      setNominalRate(safe);
      engine.setRate(safe);
      showToast(`SPEED ${safe.toFixed(2)}×`);
    } else {
      const next = Math.max(0.0, Number((outputGain - 0.1).toFixed(2)));
      setOutputGain(next);
      engine.setGains({ outputGain: next });
      showToast(`VOL ${Math.round((next / 1.5) * 100)}%`);
    }
  }, [ensureAudioReady, nominalRate, outputGain, showToast, speedPanelOpen]);

  // Export / Share WAV
  const handleExportActive = useCallback(async () => {
    const engine = engineRef.current!;
    if (engine.isInitialized) engine.click('key');

    let samples = loadedSamplesRef.current;
    let sr = sampleRate;
    if (engine.isInitialized && length > 0) {
      const exported = await engine.exportBuffer();
      samples = exported.samples;
      sr = exported.sampleRate;
    }

    if (!samples || samples.length === 0) {
      showToast('NO AUDIO');
      return;
    }

    const title = activeMemoRef.current?.title ?? 'TP7_MEMO';
    const result = await shareOrDownloadWav(samples, sr, title);
    showToast(result === 'shared' ? 'SHARED WAV' : 'WAV SAVED');
  }, [length, sampleRate, showToast]);

  const handleExportMemoById = useCallback(
    async (id: string) => {
      if (id === activeMemoRef.current?.id) {
        await handleExportActive();
        return;
      }
      const found = await getMemo(id);
      if (!found) return;
      const result = await shareOrDownloadWav(found.samples, found.meta.sampleRate, found.meta.title);
      showToast(result === 'shared' ? 'SHARED WAV' : 'WAV SAVED');
    },
    [handleExportActive, showToast]
  );

  // Memo Drawer operations
  const handleSelectMemo = useCallback(
    async (id: string) => {
      const found = await getMemo(id);
      if (!found) return;
      const engine = engineRef.current!;
      if (engine.isInitialized) {
        engine.click('key');
        engine.stop(false);
      }
      await applyLoadedMemo(found.meta, found.samples, true);
      setDrawerOpen(false);
      showToast(`LOADED ${formatMemoNumber(found.meta.number)}`);
    },
    [applyLoadedMemo, showToast]
  );

  const handleNewBlankTape = useCallback(async () => {
    const engine = engineRef.current!;
    if (engine.isInitialized) {
      engine.click('key');
      await engine.clearTape();
    }
    const num = nextMemoNumber(memos);
    const now = Date.now();
    const blank: MemoMeta = {
      id: createId(),
      number: num,
      title: `MEMO ${formatMemoNumber(num)}`,
      createdAt: now,
      updatedAt: now,
      duration: 0,
      sampleRate: engine.sampleRate,
      length: 0,
      markers: [],
      loopEnabled: false,
      loopStart: 0,
      loopEnd: 0,
      peaks: [],
    };
    activeMemoRef.current = blank;
    loadedSamplesRef.current = new Float32Array(0);
    loadedToWorkletRef.current = true;
    setActiveMemo(blank);
    setLength(0);
    setPlayhead(0);
    playheadRef.current = 0;
    setPeaks([]);
    setMarkers([]);
    setLoopA(null);
    setLoopB(null);
    setLoopEnabled(false);
    setDrawerOpen(false);
    showToast(`NEW ${formatMemoNumber(num)}`);
  }, [memos, nextMemoNumber, showToast]);

  const handleDeleteMemo = useCallback(
    async (id: string) => {
      await deleteMemo(id);
      const updated = await listMemos();
      setMemos(updated);
      if (activeMemoRef.current?.id === id) {
        if (updated.length > 0) {
          const first = await getMemo(updated[0].id);
          if (first) await applyLoadedMemo(first.meta, first.samples, true);
        } else {
          await handleNewBlankTape();
        }
      }
      showToast('DELETED');
    },
    [applyLoadedMemo, handleNewBlankTape, showToast]
  );

  const handleRenameMemo = useCallback(async (id: string, title: string) => {
    const updated = await updateMemoMeta(id, { title });
    if (updated) {
      if (activeMemoRef.current?.id === id) {
        activeMemoRef.current = updated;
        setActiveMemo(updated);
      }
      setMemos(await listMemos());
    }
  }, []);

  const handleImportAudioFile = useCallback(
    async (file: File) => {
      try {
        await ensureAudioReady();
        const arrayBuf = await file.arrayBuffer();
        const decodeCtx = new AudioContext({ sampleRate: engineRef.current!.sampleRate });
        const decoded = await decodeCtx.decodeAudioData(arrayBuf);
        await decodeCtx.close();

        // Mix down to mono Float32Array
        const ch0 = decoded.getChannelData(0);
        const mono = new Float32Array(decoded.length);
        if (decoded.numberOfChannels > 1) {
          const ch1 = decoded.getChannelData(1);
          for (let i = 0; i < decoded.length; i++) {
            mono[i] = 0.5 * (ch0[i] + ch1[i]);
          }
        } else {
          mono.set(ch0);
        }

        const num = nextMemoNumber(memos);
        const now = Date.now();
        const cleanTitle = file.name.replace(/\.[^.]+$/, '').toUpperCase().slice(0, 18) || `IMPORT ${num}`;
        const meta: MemoMeta = {
          id: createId(),
          number: num,
          title: cleanTitle,
          createdAt: now,
          updatedAt: now,
          duration: mono.length / decoded.sampleRate,
          sampleRate: decoded.sampleRate,
          length: mono.length,
          markers: [],
          loopEnabled: false,
          loopStart: 0,
          loopEnd: 0,
          peaks: computePeaks(mono, 160),
        };
        await saveMemo(meta, mono);
        setMemos(await listMemos());
        await applyLoadedMemo(meta, mono, true);
        setDrawerOpen(false);
        showToast('IMPORTED');
      } catch (err) {
        console.error('Import audio failed:', err);
        showToast('IMPORT ERR', 2000);
      }
    },
    [applyLoadedMemo, ensureAudioReady, memos, nextMemoNumber, showToast]
  );

  const handleRestoreDemo = useCallback(async () => {
    const sr = engineRef.current?.sampleRate ?? 48000;
    const demoSamples = generateDemoTape(sr);
    const demoMeta: MemoMeta = {
      id: createId(),
      number: 0,
      title: 'FIELD DEMO',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      duration: demoSamples.length / sr,
      sampleRate: sr,
      length: demoSamples.length,
      markers: [Math.floor(sr * 2), Math.floor(sr * 4), Math.floor(sr * 6)],
      loopEnabled: true,
      loopStart: 0,
      loopEnd: demoSamples.length,
      peaks: computePeaks(demoSamples, 160),
      isDemo: true,
    };
    await saveMemo(demoMeta, demoSamples);
    setMemos(await listMemos());
    await applyLoadedMemo(demoMeta, demoSamples, true);
    setDrawerOpen(false);
    showToast('DEMO LOADED');
  }, [applyLoadedMemo, showToast]);

  // Desktop keyboard shortcuts for fast testing
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (drawerOpen) return;
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.code === 'Space') {
        e.preventDefault();
        void handlePlayToggle();
      } else if (e.key === 'r' || e.key === 'R') {
        e.preventDefault();
        void handleRecordToggle();
      } else if (e.key === 's' || e.key === 'S') {
        e.preventDefault();
        void handleStop();
      } else if (e.key === 'l' || e.key === 'L') {
        e.preventDefault();
        void handleLoopButton();
      } else if (e.key === 'm' || e.key === 'M') {
        e.preventDefault();
        void handleDropCue();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [drawerOpen, handleDropCue, handleLoopButton, handlePlayToggle, handleRecordToggle, handleStop]);

  // Sync clicks flag & settings to engine
  useEffect(() => {
    const engine = engineRef.current!;
    engine.clicksEnabled = clicksEnabled;
    if (engine.isInitialized) {
      engine.setGains({ inputGain, outputGain, monitorInput });
    }
  }, [clicksEnabled, inputGain, monitorInput, outputGain]);

  return (
    <div className="tp7-viewport">
      <main className="tp7-chassis" aria-label="TP-7 Field Recorder">
        {/* Corner precision micro-screws */}
        <span className="chassis-screw chassis-screw--tl" aria-hidden="true" />
        <span className="chassis-screw chassis-screw--tr" aria-hidden="true" />
        <span className="chassis-screw chassis-screw--bl" aria-hidden="true" />
        <span className="chassis-screw chassis-screw--br" aria-hidden="true" />

        {/* TOP SECTION: Speaker Grille + OLED Display */}
        <header className="tp7-top">
          <div className="speaker-block">
            <div className="speaker-grille" aria-hidden="true">
              {Array.from({ length: 49 }).map((_, idx) => (
                <span key={idx} className="speaker-hole" />
              ))}
            </div>
            <div className="brand-row">
              <span className="brand-model">TP–7</span>
              <span
                className={`status-led ${
                  mode === 'recording' ? 'is-rec' : mode === 'playing' ? 'is-play' : ''
                }`}
                aria-hidden="true"
              />
            </div>
          </div>

          <OledDisplay
            memoNumber={activeMemo?.number ?? 0}
            title={activeMemo?.title ?? 'NO TAPE'}
            mode={mode}
            wheelHeld={wheelHeld}
            shuttleRate={shuttleRate}
            playhead={playhead}
            length={length}
            sampleRate={sampleRate}
            nominalRate={nominalRate}
            velocity={velocity}
            rms={rms}
            peak={peak}
            peaks={peaks}
            loopEnabled={loopEnabled}
            loopA={loopA}
            loopB={loopB}
            markers={markers}
            overdub={overdub}
            toast={toast}
            onSeek={(s) => void handleSeek(s)}
            onOpenMemos={() => setDrawerOpen(true)}
          />
        </header>

        {/* Mic Error notice (only shown if mic denied / insecure context) */}
        {errorMsg && (
          <div className="error-strip" role="alert">
            <span>{errorMsg}</span>
            <button type="button" onClick={() => setErrorMsg(null)}>
              ×
            </button>
          </div>
        )}

        {/* CENTER SECTION: Left Rocker + Motorized Tape Reel + Right Tactile Strip */}
        <section className="tp7-middle">
          <SideRocker
            disabled={mode === 'recording' || length <= 0}
            onShuttleChange={handleShuttleChange}
            onDetent={() => engineRef.current?.click('detent')}
          />

          <TapeReel
            playheadRef={playheadRef}
            velocityRef={velocityRef}
            sampleRate={sampleRate}
            mode={mode}
            wheelHeld={wheelHeld}
            loopEnabled={loopEnabled}
            hasAudio={length > 0}
            onWheelDown={handleWheelDown}
            onWheelDelta={handleWheelDelta}
            onWheelUp={handleWheelUp}
          />

          {/* Right edge tactile buttons (+, -, CUE NEXT) mirroring TP-7 side keys */}
          <div className="right-column" aria-label="Level and Cue Controls">
            <button
              type="button"
              className="side-dot-btn"
              onClick={() => void handleStepPlus()}
              title={speedPanelOpen ? 'Speed up (+0.05×)' : 'Volume up'}
              aria-label={speedPanelOpen ? 'Increase speed' : 'Increase volume'}
            >
              +
            </button>
            <button
              type="button"
              className="side-dot-btn"
              onClick={() => void handleStepMinus()}
              title={speedPanelOpen ? 'Speed down (-0.05×)' : 'Volume down'}
              aria-label={speedPanelOpen ? 'Decrease speed' : 'Decrease volume'}
            >
              −
            </button>
            <button
              type="button"
              className="side-dot-btn side-dot-btn--cue"
              onClick={() => void handleJumpNextCue()}
              title="Jump to next cue marker"
              aria-label="Jump to next cue marker"
            >
              ▶|
            </button>
          </div>
        </section>

        {/* INLINE VARISPEED TRAY (expands cleanly when SPD is toggled) */}
        {speedPanelOpen && (
          <section className="speed-tray" aria-label="Variable speed control">
            <div className="speed-presets">
              {SPEED_PRESETS.map((preset) => {
                const active = Math.abs(nominalRate - preset) < 0.02;
                return (
                  <button
                    key={preset}
                    type="button"
                    className={`speed-chip ${active ? 'is-active' : ''}`}
                    onClick={() => void handleChangeRate(preset)}
                  >
                    {preset > 0 ? `${preset}×` : `${preset}×`}
                  </button>
                );
              })}
            </div>
            <div className="speed-slider-row">
              <span className="speed-bound">-2×</span>
              <input
                type="range"
                className="te-slider"
                min={-2}
                max={2}
                step={0.05}
                value={nominalRate}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  const safe = Math.abs(v) < 0.12 ? (v >= 0 ? 0.15 : -0.15) : v;
                  void handleChangeRate(safe);
                }}
                aria-label="Fine varispeed slider"
              />
              <span className="speed-bound">+2×</span>
            </div>
          </section>
        )}

        {/* FUNCTION UTILITY STRIP */}
        <section className="func-strip" aria-label="Tape functions">
          <button
            type="button"
            className={`func-pill ${loopEnabled ? 'is-active' : loopA !== null ? 'is-armed' : ''}`}
            onClick={() => void handleLoopButton()}
            title="Tap to set Loop A, tap again for Loop B, third tap clears"
          >
            <span className="func-dot" />
            <span>{loopEnabled ? 'A–B' : loopA !== null ? 'SET B' : 'LOOP'}</span>
          </button>

          <button
            type="button"
            className={`func-pill ${speedPanelOpen || Math.abs(nominalRate - 1) > 0.02 ? 'is-active' : ''}`}
            onClick={() => {
              engineRef.current?.click('tick');
              setSpeedPanelOpen((v) => !v);
            }}
            onDoubleClick={() => void handleChangeRate(1.0)}
            title="Tap for Varispeed controls, double-tap to reset 1.00×"
          >
            <span className="func-dot" />
            <span>{nominalRate === 1 ? '1.0×' : `${nominalRate.toFixed(2)}×`}</span>
          </button>

          <button
            type="button"
            className={`func-pill ${markers.length > 0 ? 'is-has-cue' : ''}`}
            onClick={() => void handleDropCue()}
            title="Drop cue marker at current tape position"
          >
            <span className="func-dot" />
            <span>CUE{markers.length > 0 ? ` ${markers.length}` : ''}</span>
          </button>

          <button
            type="button"
            className={`func-pill ${overdub ? 'is-active' : ''}`}
            onClick={() => {
              engineRef.current?.click('tick');
              setOverdub((prev) => {
                const next = !prev;
                showToast(next ? 'OVERDUB ON' : 'FRESH REC');
                return next;
              });
            }}
            title="Toggle Overdub recording mode"
          >
            <span className="func-dot" />
            <span>OVR</span>
          </button>

          <button
            type="button"
            className="func-pill"
            onClick={() => void handleExportActive()}
            title="Export or Share 16-bit WAV"
          >
            <span>WAV</span>
          </button>
        </section>

        {/* BOTTOM TRANSPORT: The 4 Iconic TP-7 Mechanical Keys */}
        <footer className="transport-bar" aria-label="Transport controls">
          <button
            type="button"
            className={`tp7-key tp7-key--rec ${mode === 'recording' ? 'is-active' : ''}`}
            onClick={() => void handleRecordToggle()}
            aria-label={mode === 'recording' ? 'Stop recording' : 'Record'}
          >
            <span className="key-cap">
              <span className="key-symbol key-symbol--rec" />
            </span>
            <span className="key-label">REC</span>
          </button>

          <button
            type="button"
            className={`tp7-key tp7-key--play ${mode === 'playing' ? 'is-active' : ''}`}
            onClick={() => void handlePlayToggle()}
            aria-label={mode === 'playing' ? 'Pause' : 'Play'}
          >
            <span className="key-cap">
              {mode === 'playing' ? (
                <span className="key-symbol key-symbol--pause">
                  <i />
                  <i />
                </span>
              ) : (
                <span className="key-symbol key-symbol--play" />
              )}
            </span>
            <span className="key-label">{mode === 'playing' ? 'PAUSE' : 'PLAY'}</span>
          </button>

          <button
            type="button"
            className="tp7-key tp7-key--stop"
            onClick={() => void handleStop()}
            aria-label="Stop"
          >
            <span className="key-cap">
              <span className="key-symbol key-symbol--stop" />
            </span>
            <span className="key-label">STOP</span>
          </button>

          <button
            type="button"
            className={`tp7-key tp7-key--memo ${drawerOpen ? 'is-active' : ''}`}
            onClick={() => {
              engineRef.current?.click('key');
              setDrawerOpen(true);
            }}
            aria-label="Open memos and settings"
          >
            <span className="key-cap">
              <span className="key-symbol key-symbol--memo">
                <i />
                <i />
                <i />
              </span>
            </span>
            <span className="key-label">MEMO</span>
          </button>
        </footer>
      </main>

      {/* Memos & System Drawer */}
      <MemoDrawer
        open={drawerOpen}
        memos={memos}
        activeMemoId={activeMemo?.id ?? null}
        overdub={overdub}
        inputGain={inputGain}
        monitorInput={monitorInput}
        clicksEnabled={clicksEnabled}
        markers={markers}
        sampleRate={sampleRate}
        onClose={() => setDrawerOpen(false)}
        onSelectMemo={(id) => void handleSelectMemo(id)}
        onNewMemo={() => void handleNewBlankTape()}
        onDeleteMemo={(id) => void handleDeleteMemo(id)}
        onRenameMemo={(id, title) => void handleRenameMemo(id, title)}
        onExportMemo={(id) => void handleExportMemoById(id)}
        onImportAudioFile={(file) => void handleImportAudioFile(file)}
        onRestoreDemo={() => void handleRestoreDemo()}
        onToggleOverdub={(val) => setOverdub(val)}
        onChangeInputGain={(val) => setInputGain(val)}
        onToggleMonitor={(val) => setMonitorInput(val)}
        onToggleClicks={(val) => setClicksEnabled(val)}
        onJumpToMarker={(sample) => void handleSeek(sample)}
        onClearMarkers={() => {
          setMarkers([]);
          if (activeMemoRef.current) {
            activeMemoRef.current = { ...activeMemoRef.current, markers: [] };
            void updateMemoMeta(activeMemoRef.current.id, { markers: [] });
          }
          showToast('CUES CLEARED');
        }}
      />
    </div>
  );
}

export default App;

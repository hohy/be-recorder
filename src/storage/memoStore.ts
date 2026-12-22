export interface MemoMeta {
  id: string;
  number: number;
  title: string;
  createdAt: number;
  updatedAt: number;
  duration: number;
  sampleRate: number;
  length: number;
  markers: number[]; // sample positions
  loopEnabled: boolean;
  loopStart: number;
  loopEnd: number;
  peaks: number[];
  isDemo?: boolean;
}

export interface MemoRecord extends MemoMeta {
  samples: ArrayBuffer; // Float32Array backing buffer
}

const DB_NAME = 'tp7-field-recorder';
const DB_VERSION = 1;
const STORE_MEMOS = 'memos';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_MEMOS)) {
        const store = db.createObjectStore(STORE_MEMOS, { keyPath: 'id' });
        store.createIndex('createdAt', 'createdAt', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function listMemos(): Promise<MemoMeta[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_MEMOS, 'readonly');
    const store = tx.objectStore(STORE_MEMOS);
    const req = store.getAll();
    req.onsuccess = () => {
      const records = (req.result as MemoRecord[]).map((r) => {
        const { samples: _omit, ...meta } = r;
        void _omit;
        return meta;
      });
      records.sort((a, b) => b.createdAt - a.createdAt);
      resolve(records);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function getMemo(id: string): Promise<{ meta: MemoMeta; samples: Float32Array } | null> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_MEMOS, 'readonly');
    const store = tx.objectStore(STORE_MEMOS);
    const req = store.get(id);
    req.onsuccess = () => {
      const rec = req.result as MemoRecord | undefined;
      if (!rec) {
        resolve(null);
        return;
      }
      const { samples, ...meta } = rec;
      resolve({
        meta,
        samples: new Float32Array(samples),
      });
    };
    req.onerror = () => reject(req.error);
  });
}

export async function saveMemo(meta: MemoMeta, samples: Float32Array): Promise<void> {
  const db = await openDb();
  // Create a clean tightly-packed ArrayBuffer copy
  const packed = new Float32Array(samples.length);
  packed.set(samples);

  const record: MemoRecord = {
    ...meta,
    samples: packed.buffer,
  };

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_MEMOS, 'readwrite');
    tx.objectStore(STORE_MEMOS).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function updateMemoMeta(id: string, patch: Partial<MemoMeta>): Promise<MemoMeta | null> {
  const existing = await getMemo(id);
  if (!existing) return null;
  const updated: MemoMeta = {
    ...existing.meta,
    ...patch,
    updatedAt: Date.now(),
  };
  await saveMemo(updated, existing.samples);
  return updated;
}

export async function deleteMemo(id: string): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_MEMOS, 'readwrite');
    tx.objectStore(STORE_MEMOS).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export function formatMemoNumber(n: number): string {
  return String(n).padStart(3, '0');
}

export function formatTimecode(seconds: number): string {
  const clamped = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const mins = Math.floor(clamped / 60);
  const secs = Math.floor(clamped % 60);
  const cs = Math.floor((clamped - Math.floor(clamped)) * 100);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

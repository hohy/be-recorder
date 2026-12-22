import React, { useRef, useState } from 'react';
import { Download, Plus, RotateCcw, Trash2, Upload, Volume2, X } from 'lucide-react';
import { formatMemoNumber, formatTimecode, type MemoMeta } from '../storage/memoStore';

interface MemoDrawerProps {
  open: boolean;
  memos: MemoMeta[];
  activeMemoId: string | null;
  overdub: boolean;
  inputGain: number;
  monitorInput: boolean;
  clicksEnabled: boolean;
  markers: number[];
  sampleRate: number;
  onClose: () => void;
  onSelectMemo: (id: string) => void;
  onNewMemo: () => void;
  onDeleteMemo: (id: string) => void;
  onRenameMemo: (id: string, title: string) => void;
  onExportMemo: (id: string) => void;
  onImportAudioFile: (file: File) => void;
  onRestoreDemo: () => void;
  onToggleOverdub: (val: boolean) => void;
  onChangeInputGain: (val: number) => void;
  onToggleMonitor: (val: boolean) => void;
  onToggleClicks: (val: boolean) => void;
  onJumpToMarker: (sample: number) => void;
  onClearMarkers: () => void;
}

export const MemoDrawer: React.FC<MemoDrawerProps> = ({
  open,
  memos,
  activeMemoId,
  overdub,
  inputGain,
  monitorInput,
  clicksEnabled,
  markers,
  sampleRate,
  onClose,
  onSelectMemo,
  onNewMemo,
  onDeleteMemo,
  onRenameMemo,
  onExportMemo,
  onImportAudioFile,
  onRestoreDemo,
  onToggleOverdub,
  onChangeInputGain,
  onToggleMonitor,
  onToggleClicks,
  onJumpToMarker,
  onClearMarkers,
}) => {
  const [tab, setTab] = useState<'memos' | 'settings'>('memos');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  if (!open) return null;

  const commitRename = (id: string) => {
    const trimmed = draftTitle.trim();
    if (trimmed) {
      onRenameMemo(id, trimmed);
    }
    setEditingId(null);
  };

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <div className="drawer-sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Memos and Settings">
        <div className="drawer-header">
          <div className="drawer-tabs">
            <button
              type="button"
              className={`drawer-tab ${tab === 'memos' ? 'is-active' : ''}`}
              onClick={() => setTab('memos')}
            >
              MEMOS ({memos.length})
            </button>
            <button
              type="button"
              className={`drawer-tab ${tab === 'settings' ? 'is-active' : ''}`}
              onClick={() => setTab('settings')}
            >
              SYSTEM
            </button>
          </div>
          <button type="button" className="drawer-close" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>

        {tab === 'memos' ? (
          <div className="drawer-body">
            <div className="drawer-actions">
              <button type="button" className="drawer-action-btn drawer-action-btn--primary" onClick={onNewMemo}>
                <Plus size={15} />
                <span>NEW TAPE</span>
              </button>
              <button
                type="button"
                className="drawer-action-btn"
                onClick={() => fileInputRef.current?.click()}
              >
                <Upload size={15} />
                <span>IMPORT AUDIO</span>
              </button>
              <button type="button" className="drawer-action-btn" onClick={onRestoreDemo}>
                <RotateCcw size={14} />
                <span>DEMO</span>
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="audio/*"
                hidden
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) onImportAudioFile(file);
                  e.target.value = '';
                }}
              />
            </div>

            {memos.length === 0 ? (
              <div className="drawer-empty">
                No tapes saved yet. Press ● REC to capture audio or tap DEMO to load the built-in loop.
              </div>
            ) : (
              <ul className="memo-list">
                {memos.map((m) => {
                  const isActive = m.id === activeMemoId;
                  const isEditing = editingId === m.id;
                  return (
                    <li key={m.id} className={`memo-item ${isActive ? 'is-active' : ''}`}>
                      <div
                        className="memo-item-main"
                        onClick={() => {
                          if (!isEditing) onSelectMemo(m.id);
                        }}
                      >
                        <div className="memo-item-top">
                          <span className="memo-item-num">{formatMemoNumber(m.number)}</span>
                          {isEditing ? (
                            <input
                              className="memo-rename-input"
                              value={draftTitle}
                              autoFocus
                              onClick={(e) => e.stopPropagation()}
                              onChange={(e) => setDraftTitle(e.target.value)}
                              onBlur={() => commitRename(m.id)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') commitRename(m.id);
                                if (e.key === 'Escape') setEditingId(null);
                              }}
                            />
                          ) : (
                            <span
                              className="memo-item-title"
                              onDoubleClick={(e) => {
                                e.stopPropagation();
                                setEditingId(m.id);
                                setDraftTitle(m.title);
                              }}
                              title="Double-tap to rename"
                            >
                              {m.title}
                            </span>
                          )}
                          <span className="memo-item-dur">{formatTimecode(m.duration)}</span>
                        </div>

                        <div className="memo-mini-wave" aria-hidden="true">
                          {(m.peaks.length ? m.peaks.filter((_, i) => i % 4 === 0) : new Array(32).fill(0.05)).map(
                            (p, idx) => (
                              <span
                                key={idx}
                                className="memo-mini-bar"
                                style={{ height: `${Math.max(12, Math.round(Math.pow(p, 0.7) * 100))}%` }}
                              />
                            )
                          )}
                        </div>
                      </div>

                      <div className="memo-item-controls">
                        <button
                          type="button"
                          className="memo-icon-btn"
                          onClick={() => onExportMemo(m.id)}
                          title="Export / Share WAV"
                          aria-label={`Export ${m.title}`}
                        >
                          <Download size={15} />
                        </button>
                        <button
                          type="button"
                          className="memo-icon-btn memo-icon-btn--danger"
                          onClick={() => onDeleteMemo(m.id)}
                          title="Delete memo"
                          aria-label={`Delete ${m.title}`}
                        >
                          <Trash2 size={15} />
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        ) : (
          <div className="drawer-body drawer-settings">
            <div className="setting-row">
              <div>
                <div className="setting-title">OVERDUB MODE</div>
                <div className="setting-desc">Layer new microphone audio on top of existing tape</div>
              </div>
              <button
                type="button"
                className={`te-switch ${overdub ? 'is-on' : ''}`}
                onClick={() => onToggleOverdub(!overdub)}
                aria-pressed={overdub}
              >
                <span className="te-switch-knob" />
              </button>
            </div>

            <div className="setting-row setting-row--stack">
              <div className="setting-head">
                <div className="setting-title">MIC INPUT GAIN</div>
                <div className="setting-val">{Math.round(inputGain * 100)}%</div>
              </div>
              <input
                type="range"
                className="te-slider"
                min={0.2}
                max={2.5}
                step={0.05}
                value={inputGain}
                onChange={(e) => onChangeInputGain(Number(e.target.value))}
              />
            </div>

            <div className="setting-row">
              <div>
                <div className="setting-title">INPUT MONITOR</div>
                <div className="setting-desc">Hear mic live while recording (best with headphones)</div>
              </div>
              <button
                type="button"
                className={`te-switch ${monitorInput ? 'is-on' : ''}`}
                onClick={() => onToggleMonitor(!monitorInput)}
                aria-pressed={monitorInput}
              >
                <span className="te-switch-knob" />
              </button>
            </div>

            <div className="setting-row">
              <div>
                <div className="setting-title">
                  <Volume2 size={13} style={{ display: 'inline', verticalAlign: '-2px', marginRight: 5 }} />
                  TACTILE KEY CLICKS
                </div>
                <div className="setting-desc">Subtle mechanical switch feedback on iPhone</div>
              </div>
              <button
                type="button"
                className={`te-switch ${clicksEnabled ? 'is-on' : ''}`}
                onClick={() => onToggleClicks(!clicksEnabled)}
                aria-pressed={clicksEnabled}
              >
                <span className="te-switch-knob" />
              </button>
            </div>

            <div className="setting-row setting-row--stack">
              <div className="setting-head">
                <div className="setting-title">CUE MARKERS ({markers.length})</div>
                {markers.length > 0 && (
                  <button type="button" className="setting-link-btn" onClick={onClearMarkers}>
                    CLEAR ALL
                  </button>
                )}
              </div>
              {markers.length === 0 ? (
                <div className="setting-desc">Tap CUE on the deck to drop jump markers on the tape.</div>
              ) : (
                <div className="cue-chip-list">
                  {markers.map((m, idx) => (
                    <button
                      key={`${m}-${idx}`}
                      type="button"
                      className="cue-chip"
                      onClick={() => {
                        onJumpToMarker(m);
                        onClose();
                      }}
                    >
                      #{idx + 1} · {formatTimecode(m / Math.max(1, sampleRate))}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="setting-footnote">
              TP-7 WEB · PWA · OFFLINE INDEXEDDB STORAGE · 16-BIT WAV EXPORT
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

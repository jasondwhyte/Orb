import React, { useState } from 'react';
import {
  Activity,
  ArrowDown,
  ArrowUp,
  Command,
  Maximize2,
  Minimize2,
  Minus,
  Pause,
  PictureInPicture2,
  Play,
  Radar,
  Search,
  X,
} from 'lucide-react';
import type { GlobalSummary } from '@shared/types';
import { formatBps, formatRttShort } from '../utils/format';

interface TitleBarProps {
  hostname: string;
  osVersion: string;
  paused: boolean;
  summary: GlobalSummary;
  hudOpen: boolean;
  onTogglePause: () => void;
  onScanAll: () => void;
  onOpenPalette: () => void;
  onToggleHud: () => void;
}

export const TitleBar: React.FC<TitleBarProps> = ({
  hostname,
  paused,
  summary,
  hudOpen,
  onTogglePause,
  onScanAll,
  onOpenPalette,
  onToggleHud,
}) => {
  const [maximized, setMaximized] = useState(false);

  const handleToggleMax = async () => {
    const res = await window.orb.windowToggleMaximize();
    setMaximized(res);
  };

  return (
    <header
      className="app-drag h-11 shrink-0 flex items-center justify-between px-3 border-b select-none"
      style={{
        backgroundColor: 'var(--orb-panel)',
        borderColor: 'var(--orb-border)',
      }}
    >
      {/* Left: Brand & Host core identity */}
      <div className="flex items-center gap-3 min-w-0">
        <div className="flex items-center gap-2">
          <div className="relative w-6 h-6 flex items-center justify-center">
            <span
              className="absolute inset-0 rounded-full border"
              style={{ borderColor: 'rgba(34, 211, 167, 0.45)' }}
            />
            <span
              className="absolute inset-1 rounded-full border"
              style={{ borderColor: 'rgba(56, 189, 248, 0.45)' }}
            />
            <span
              className="w-2 h-2 rounded-full"
              style={{
                backgroundColor: summary.offlineHosts > 0 ? '#f43f5e' : '#22d3a7',
                boxShadow:
                  summary.offlineHosts > 0
                    ? '0 0 8px rgba(244,63,94,0.85)'
                    : '0 0 8px rgba(34,211,167,0.85)',
              }}
            />
          </div>
          <span className="font-semibold tracking-tight text-sm">ORB</span>
          <span
            className="text-[10px] font-mono-tabular px-1.5 py-0.5 rounded border uppercase tracking-wider hidden sm:inline-block"
            style={{
              borderColor: 'var(--orb-border)',
              color: 'var(--orb-text-muted)',
              backgroundColor: 'var(--orb-surface)',
            }}
          >
            {hostname || 'LOCAL'}
          </span>
        </div>

        {/* Live Telemetry Strip */}
        <div
          className="hidden lg:flex items-center gap-3 px-2.5 py-1 rounded-md border text-[11px] font-mono-tabular"
          style={{
            backgroundColor: 'var(--orb-surface)',
            borderColor: 'var(--orb-border)',
          }}
        >
          <span className="flex items-center gap-1.5" title="Online hosts">
            <span className="w-1.5 h-1.5 rounded-full bg-[#22d3a7]" />
            <span className="text-[#22d3a7] font-semibold">{summary.onlineHosts}</span>
          </span>
          <span className="flex items-center gap-1.5" title="Degraded hosts">
            <span className="w-1.5 h-1.5 rounded-full bg-[#f59e0b]" />
            <span className="text-[#f59e0b] font-semibold">{summary.degradedHosts}</span>
          </span>
          <span className="flex items-center gap-1.5" title="Offline hosts">
            <span className="w-1.5 h-1.5 rounded-full bg-[#f43f5e]" />
            <span className="text-[#f43f5e] font-semibold">{summary.offlineHosts}</span>
          </span>
          <span className="w-px h-3 bg-slate-700/60" />
          <span className="flex items-center gap-1" style={{ color: 'var(--orb-text-muted)' }}>
            <Activity className="w-3 h-3 text-cyan-400" />
            <span>{formatRttShort(summary.avgRttMs)}</span>
          </span>
          <span className="w-px h-3 bg-slate-700/60" />
          <span className="flex items-center gap-1 text-emerald-400/90" title="Aggregate NIC Receive">
            <ArrowDown className="w-3 h-3" />
            {formatBps(summary.totalRxBps)}
          </span>
          <span className="flex items-center gap-1 text-sky-400/90" title="Aggregate NIC Transmit">
            <ArrowUp className="w-3 h-3" />
            {formatBps(summary.totalTxBps)}
          </span>
        </div>
      </div>

      {/* Center: Command Palette Search Bar */}
      <button
        onClick={onOpenPalette}
        className="app-no-drag hidden md:flex items-center justify-between gap-4 w-72 lg:w-80 h-7 px-2.5 rounded-md border text-xs transition-colors hover:border-cyan-400/50 cursor-pointer"
        style={{
          backgroundColor: 'var(--orb-surface)',
          borderColor: 'var(--orb-border)',
          color: 'var(--orb-text-muted)',
        }}
      >
        <span className="flex items-center gap-2 truncate">
          <Search className="w-3.5 h-3.5 opacity-70" />
          <span>Jump to host, IP, MAC, or command…</span>
        </span>
        <kbd
          className="flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-mono-tabular border"
          style={{ borderColor: 'var(--orb-border)', backgroundColor: 'var(--orb-panel)' }}
        >
          <Command className="w-2.5 h-2.5" />K
        </kbd>
      </button>

      {/* Right: Action Controls + Windows Caption Buttons */}
      <div className="app-no-drag flex items-center gap-1.5">
        <button
          onClick={onScanAll}
          disabled={summary.activeScans > 0}
          title="Sweep all enabled networks (Ctrl+Shift+S)"
          className="h-7 px-2.5 rounded-md border text-[11px] font-medium flex items-center gap-1.5 transition-all cursor-pointer disabled:opacity-60"
          style={{
            backgroundColor: summary.activeScans > 0 ? 'rgba(129, 140, 248, 0.16)' : 'var(--orb-surface)',
            borderColor: summary.activeScans > 0 ? 'rgba(129, 140, 248, 0.45)' : 'var(--orb-border)',
            color: summary.activeScans > 0 ? '#a5b4fc' : 'var(--orb-text)',
          }}
        >
          <Radar className={`w-3.5 h-3.5 ${summary.activeScans > 0 ? 'animate-spin text-indigo-400' : 'text-emerald-400'}`} />
          <span>{summary.activeScans > 0 ? `Sweeping (${summary.activeScans})` : 'Sweep All'}</span>
        </button>

        <button
          onClick={onTogglePause}
          title={paused ? 'Resume live monitoring (Space)' : 'Pause live monitoring (Space)'}
          className="h-7 px-2 rounded-md border text-[11px] font-medium flex items-center gap-1 transition-colors cursor-pointer"
          style={{
            backgroundColor: paused ? 'rgba(245, 158, 11, 0.15)' : 'var(--orb-surface)',
            borderColor: paused ? 'rgba(245, 158, 11, 0.45)' : 'var(--orb-border)',
            color: paused ? '#f59e0b' : 'var(--orb-text-muted)',
          }}
        >
          {paused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
          <span className="hidden xl:inline">{paused ? 'Paused' : 'Live'}</span>
        </button>

        <button
          onClick={onToggleHud}
          title="Toggle Floating Always-on-Top Mini-HUD (Ctrl+H)"
          className="h-7 px-2 rounded-md border text-[11px] font-medium flex items-center gap-1 transition-colors cursor-pointer"
          style={{
            backgroundColor: hudOpen ? 'rgba(56, 189, 248, 0.18)' : 'var(--orb-surface)',
            borderColor: hudOpen ? 'rgba(56, 189, 248, 0.45)' : 'var(--orb-border)',
            color: hudOpen ? '#38bdf8' : 'var(--orb-text-muted)',
          }}
        >
          <PictureInPicture2 className="w-3.5 h-3.5" />
          <span className="hidden xl:inline">HUD</span>
        </button>

        <div className="w-px h-4 mx-1" style={{ backgroundColor: 'var(--orb-border)' }} />

        <button
          onClick={() => void window.orb.windowMinimize()}
          className="w-8 h-7 rounded flex items-center justify-center hover:bg-slate-500/20 transition-colors cursor-pointer"
          style={{ color: 'var(--orb-text-muted)' }}
          aria-label="Minimize"
        >
          <Minus className="w-3.5 h-3.5" />
        </button>
        <button
          onClick={() => void handleToggleMax()}
          className="w-8 h-7 rounded flex items-center justify-center hover:bg-slate-500/20 transition-colors cursor-pointer"
          style={{ color: 'var(--orb-text-muted)' }}
          aria-label="Maximize"
        >
          {maximized ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
        </button>
        <button
          onClick={() => void window.orb.windowClose()}
          className="w-8 h-7 rounded flex items-center justify-center hover:bg-rose-500/80 hover:text-white transition-colors cursor-pointer"
          style={{ color: 'var(--orb-text-muted)' }}
          aria-label="Close"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </header>
  );
};

import React, { useEffect, useRef, useState } from 'react';
import { FolderOpen, Globe, Monitor, Power, Terminal } from 'lucide-react';
import type { HostRecord } from '@shared/types';
import { fieldStyle, SectionTitle, sectionStyle } from './shared';

type Tool = Parameters<typeof window.orb.launchTool>[0]['tool'];

const TOOLS: Array<{ tool: Tool; label: string; icon: React.ReactNode; hover: string }> = [
  { tool: 'https', label: 'HTTPS', icon: <Globe className="w-3.5 h-3.5 text-cyan-400" />, hover: 'hover:border-cyan-400/50' },
  { tool: 'http', label: 'HTTP', icon: <Globe className="w-3.5 h-3.5 text-slate-400" />, hover: 'hover:border-cyan-400/50' },
  { tool: 'ssh', label: 'SSH', icon: <Terminal className="w-3.5 h-3.5 text-emerald-400" />, hover: 'hover:border-emerald-400/50' },
  { tool: 'rdp', label: 'RDP', icon: <Monitor className="w-3.5 h-3.5 text-indigo-400" />, hover: 'hover:border-indigo-400/50' },
  { tool: 'smb', label: 'SMB', icon: <FolderOpen className="w-3.5 h-3.5 text-amber-400" />, hover: 'hover:border-amber-400/50' },
];

const buttonClass = 'py-1.5 px-2 rounded-lg border text-[11px] flex items-center justify-center gap-1.5 cursor-pointer';

/** Open the device in a browser, SSH, RDP or Explorer, or wake it with a magic packet. */
export const QuickActions: React.FC<{ host: HostRecord; broadcastIp?: string }> = ({ host, broadcastIp }) => {
  const [wolStatus, setWolStatus] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const handleWol = async () => {
    if (!host.mac) return;
    const res = await window.orb.sendWol(host.mac, broadcastIp);
    setWolStatus(res.ok ? 'Magic Packet dispatched!' : res.error || 'Failed');
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setWolStatus(null), 3000);
  };

  return (
    <div className="rounded-xl border p-3" style={sectionStyle}>
      <SectionTitle className="mb-2">Windows Quick Actions</SectionTitle>
      <div className="grid grid-cols-3 gap-1.5">
        {TOOLS.map((t) => (
          <button
            key={t.tool}
            onClick={() => void window.orb.launchTool({ tool: t.tool, target: host.ip })}
            className={`${buttonClass} ${t.hover}`}
            style={fieldStyle}
          >
            {t.icon} {t.label}
          </button>
        ))}
        <button
          disabled={!host.mac}
          onClick={() => void handleWol()}
          className={`${buttonClass} hover:border-emerald-400/50 disabled:opacity-40`}
          style={fieldStyle}
          title={host.mac ? `Send Wake-on-LAN to ${host.mac}` : 'MAC required for Wake-on-LAN'}
        >
          <Power className="w-3.5 h-3.5 text-emerald-400" /> WoL
        </button>
      </div>
      {wolStatus && <div className="mt-2 text-[11px] text-emerald-400 font-mono-tabular">{wolStatus}</div>}
    </div>
  );
};

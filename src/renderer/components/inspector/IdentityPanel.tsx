import React from 'react';
import { isHostAway } from '@shared/away';
import type { HostRecord, NetworkGroup } from '@shared/types';
import { formatRelativeTime } from '../../utils/format';
import { CopyIcon, SectionTitle, sectionStyle, useCopyFeedback } from './shared';

const Label: React.FC<{ children: React.ReactNode }> = ({ children }) => <span style={{ color: 'var(--orb-text-dim)' }}>{children}</span>;

/** What Orb knows about who this device is: names, addresses, vendor, OS guess and discovery details. */
export const IdentityPanel: React.FC<{ host: HostRecord; network?: NetworkGroup }> = ({ host, network }) => {
  const { copiedKey, copy } = useCopyFeedback();

  return (
    <div className="rounded-xl border p-3 space-y-2 text-xs" style={sectionStyle}>
      <SectionTitle>Fingerprint & Identity</SectionTitle>
      <div className="grid grid-cols-2 gap-y-1.5 text-[11px]">
        <Label>Hostname</Label>
        <span className="font-mono-tabular truncate text-right">{host.hostname || '—'}</span>

        <Label>MAC Address</Label>
        <span className="font-mono-tabular text-right flex items-center justify-end gap-1">
          {host.mac || '—'}
          {host.mac && (
            <button onClick={() => copy('mac', host.mac!)} className="p-0.5 hover:bg-slate-500/20 rounded cursor-pointer">
              <CopyIcon copied={copiedKey === 'mac'} />
            </button>
          )}
        </span>

        {host.ipv6Addresses && host.ipv6Addresses.length > 0 && (
          <>
            <Label>IPv6</Label>
            <span className="font-mono-tabular text-right flex flex-col items-end gap-0.5 min-w-0">
              {host.ipv6Addresses.map((ip) => (
                <span key={ip} className="flex items-center gap-1 max-w-full">
                  <span className="truncate" title={ip}>
                    {ip}
                  </span>
                  <button
                    onClick={() => copy(`v6-${ip}`, ip)}
                    aria-label={`Copy ${ip}`}
                    className="p-0.5 hover:bg-slate-500/20 rounded cursor-pointer shrink-0"
                  >
                    <CopyIcon copied={copiedKey === `v6-${ip}`} />
                  </button>
                </span>
              ))}
            </span>
          </>
        )}

        <Label>OUI Vendor</Label>
        <span className="truncate text-right">{host.vendor || 'Unknown'}</span>

        <Label>OS / TTL Guess</Label>
        <span className="truncate text-right">
          {host.osGuess || (host.stats.lastResponderTtl ? `TTL ${host.stats.lastResponderTtl}` : '—')}
        </span>

        <Label>Discovered Via</Label>
        <span className="font-mono-tabular text-right uppercase text-[10px] text-cyan-400">{host.discoveredBy.join(' · ')}</span>

        <Label>Last Seen</Label>
        <span className="font-mono-tabular text-right">{formatRelativeTime(host.stats.lastSeenAt)}</span>
      </div>

      {host.stale && (
        <div className="p-2 rounded-lg bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-300">
          Another device now uses {host.ip}. Monitoring is paused until this device&apos;s MAC shows up again.
        </div>
      )}

      {!host.stale && network && isHostAway(host, network) && (
        <div className="p-2 rounded-lg bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-300">
          Away: {network.name} is on {network.cidr} now, which does not include {host.ip}. Monitoring is paused until the adapter is back on
          this device&apos;s network.
        </div>
      )}

      {host.previousIps && host.previousIps.length > 0 && (
        <div className="p-2 rounded-lg border text-[11px]" style={{ borderColor: 'var(--orb-border)', color: 'var(--orb-text-muted)' }}>
          Previously at: <span className="font-mono-tabular">{host.previousIps.join(', ')}</span>
        </div>
      )}

      {host.previousMacs && host.previousMacs.length > 0 && (
        <div className="p-2 rounded-lg bg-rose-500/10 border border-rose-500/30 text-[11px] text-rose-300">
          Previous MAC(s): <span className="font-mono-tabular">{host.previousMacs.join(', ')}</span>
        </div>
      )}

      {host.ssdpInfo && (host.ssdpInfo.friendlyName || host.ssdpInfo.modelName) && (
        <div className="pt-1.5 border-t text-[11px]" style={{ borderColor: 'var(--orb-border)' }}>
          <Label>UPnP/SSDP: </Label>
          <span>{[host.ssdpInfo.friendlyName, host.ssdpInfo.manufacturer, host.ssdpInfo.modelName].filter(Boolean).join(' — ')}</span>
        </div>
      )}

      {host.tailscaleInfo && (
        <div className="pt-1.5 border-t text-[11px] flex items-center justify-between" style={{ borderColor: 'var(--orb-border)' }}>
          <span className="text-violet-400">Tailscale Mesh</span>
          <span className="font-mono-tabular">
            {host.tailscaleInfo.direct ? 'Direct P2P' : host.tailscaleInfo.relay ? `DERP (${host.tailscaleInfo.relay})` : 'Mesh'}
            {host.tailscaleInfo.exitNode ? ' · EXIT' : ''}
          </span>
        </div>
      )}

      {host.mdnsServices && host.mdnsServices.length > 0 && (
        <div className="pt-1.5 border-t" style={{ borderColor: 'var(--orb-border)' }}>
          <div className="text-[10px] uppercase mb-1" style={{ color: 'var(--orb-text-dim)' }}>
            mDNS / Bonjour Services
          </div>
          <div className="flex flex-wrap gap-1">
            {host.mdnsServices.slice(0, 8).map((s) => (
              <span key={s} className="px-1.5 py-0.5 rounded text-[10px] font-mono-tabular bg-indigo-500/15 text-indigo-300">
                {s}
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

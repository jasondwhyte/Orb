import type { ExportRequest, HostRecord, NetworkGroup, OrbEvent } from '../../shared/types';

/**
 * Quote a CSV cell. Text that starts with = + - @ (or a tab/CR) is prefixed with an apostrophe
 * so Excel and Sheets treat it as text, not a formula: hostnames, mDNS names and SSDP friendly
 * names come from devices on the network and must not be able to run formulas when opened.
 */
export function csvCell(val: unknown): string {
  let s = val === null || val === undefined ? '' : String(val);
  if (typeof val === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

/** Keep device-supplied text from breaking Markdown table rows or injecting markup. */
export function mdCell(val: unknown): string {
  const s = val === null || val === undefined ? '' : String(val);
  return s.replace(/[\r\n]+/g, ' ').replace(/[|\\`*_<>\[\]]/g, (c) => `\\${c}`);
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] || c));
}

export function generateExportContent(
  req: ExportRequest,
  networks: NetworkGroup[],
  hosts: HostRecord[],
  events: OrbEvent[],
): { content: string; extension: string; mime: string } {
  const netMap = new Map(networks.map((n) => [n.id, n]));
  const filteredHosts = req.networkId ? hosts.filter((h) => h.networkId === req.networkId) : hosts;
  const filteredEvents = req.networkId ? events.filter((e) => !e.networkId || e.networkId === req.networkId) : events;

  if (req.format === 'json') {
    return {
      extension: 'json',
      mime: 'application/json',
      content: JSON.stringify(
        {
          exportedAt: new Date().toISOString(),
          tool: 'Orb Multi-Network Observatory',
          networks: req.networkId ? networks.filter((n) => n.id === req.networkId) : networks,
          hosts: filteredHosts,
          events: req.includeEvents ? filteredEvents : undefined,
        },
        null,
        2,
      ),
    };
  }

  if (req.format === 'csv') {
    const headers = [
      'Network',
      'IP',
      'Alias',
      'Hostname',
      'Status',
      'DeviceClass',
      'Vendor',
      'MAC',
      'ProbeMode',
      'LastRttMs',
      'AvgRttMs',
      'P95RttMs',
      'JitterMs',
      'LossPct',
      'UptimePct',
      'OpenPorts',
      'Trusted',
      'DiscoveredBy',
      'OSGuess',
    ];
    const rows = filteredHosts.map((h) => [
      netMap.get(h.networkId)?.name || h.networkId,
      h.ip,
      h.alias || '',
      h.hostname || '',
      h.status,
      h.deviceClass,
      h.vendor || '',
      h.mac || '',
      h.probe.mode,
      h.stats.lastRttMs ?? '',
      h.stats.avgRttMs ?? '',
      h.stats.p95RttMs ?? '',
      h.stats.jitterMs ?? '',
      h.stats.lossPct,
      h.stats.uptimePct,
      h.ports
        .filter((p) => p.open)
        .map((p) => `${p.port}/${p.service}`)
        .join(';'),
      h.trusted ? 'yes' : 'no',
      h.discoveredBy.join(';'),
      h.osGuess || '',
    ]);
    return {
      extension: 'csv',
      mime: 'text/csv',
      content: [headers.map(csvCell).join(','), ...rows.map((r) => r.map(csvCell).join(','))].join('\r\n'),
    };
  }

  if (req.format === 'markdown') {
    const online = filteredHosts.filter((h) => h.status === 'online').length;
    const degraded = filteredHosts.filter((h) => h.status === 'degraded').length;
    const offline = filteredHosts.filter((h) => h.status === 'offline').length;
    const lines = [
      `# Orb Multi-Network Telemetry Report`,
      ``,
      `Generated: **${new Date().toLocaleString()}**`,
      `Summary: **${filteredHosts.length}** hosts (${online} online, ${degraded} degraded, ${offline} offline)`,
      ``,
      `| Network | IP | Name | Status | Vendor / Class | Last RTT | Avg / P95 | Jitter | Loss % | Open Ports |`,
      `|---|---|---|---|---|---:|---:|---:|---:|---|`,
      ...filteredHosts.map((h) => {
        const netName = mdCell(netMap.get(h.networkId)?.name || h.networkId);
        const name = mdCell(h.alias || h.hostname || '—');
        const ports = h.ports
          .filter((p) => p.open)
          .map((p) => p.port)
          .join(', ');
        return `| ${netName} | \`${h.ip}\` | ${name} | ${h.status.toUpperCase()} | ${mdCell(h.vendor || h.deviceClass)} | ${h.stats.lastRttMs !== null ? `${h.stats.lastRttMs}ms` : '—'} | ${h.stats.avgRttMs !== null ? `${h.stats.avgRttMs}/${h.stats.p95RttMs ?? '—'}ms` : '—'} | ${h.stats.jitterMs !== null ? `${h.stats.jitterMs}ms` : '—'} | ${h.stats.lossPct}% | ${ports || '—'} |`;
      }),
    ];
    if (req.includeEvents && filteredEvents.length > 0) {
      lines.push('', '## Recent Events', '');
      for (const ev of filteredEvents.slice(0, 50)) {
        lines.push(`- **${new Date(ev.timestamp).toLocaleTimeString()}** [${ev.severity.toUpperCase()}] ${mdCell(ev.title)} — ${mdCell(ev.detail)}`);
      }
    }
    return { extension: 'md', mime: 'text/markdown', content: lines.join('\n') };
  }

  // Standalone styled HTML diagnostic report
  const online = filteredHosts.filter((h) => h.status === 'online').length;
  const degraded = filteredHosts.filter((h) => h.status === 'degraded').length;
  const offline = filteredHosts.filter((h) => h.status === 'offline').length;

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Orb Network Telemetry Report</title>
<style>
  body { font-family: 'Segoe UI', system-ui, sans-serif; background: #07090d; color: #e2e8f0; margin: 0; padding: 32px; }
  h1 { margin: 0 0 6px; font-size: 22px; color: #f8fafc; letter-spacing: -0.02em; }
  .meta { color: #94a3b8; font-size: 13px; margin-bottom: 24px; }
  .cards { display: grid; grid-template-columns: repeat(4, minmax(140px, 1fr)); gap: 12px; margin-bottom: 24px; }
  .card { background: #0c1017; border: 1px solid rgba(148,163,184,0.14); border-radius: 10px; padding: 14px 16px; }
  .card .label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.08em; color: #94a3b8; }
  .card .val { font-size: 24px; font-weight: 600; margin-top: 4px; font-variant-numeric: tabular-nums; }
  table { width: 100%; border-collapse: collapse; background: #0c1017; border: 1px solid rgba(148,163,184,0.14); border-radius: 10px; overflow: hidden; font-size: 12.5px; }
  th { text-align: left; padding: 10px 12px; background: #131924; color: #94a3b8; font-weight: 600; text-transform: uppercase; font-size: 10.5px; letter-spacing: 0.06em; }
  td { padding: 9px 12px; border-top: 1px solid rgba(148,163,184,0.08); font-variant-numeric: tabular-nums; }
  .mono { font-family: 'Cascadia Code', Consolas, monospace; }
  .pill { display: inline-block; padding: 2px 8px; border-radius: 99px; font-size: 10.5px; font-weight: 600; text-transform: uppercase; }
  .online { background: rgba(34,211,167,0.15); color: #22d3a7; }
  .degraded { background: rgba(245,158,11,0.15); color: #f59e0b; }
  .offline { background: rgba(244,63,94,0.15); color: #f43f5e; }
  .unknown { background: rgba(148,163,184,0.15); color: #94a3b8; }
</style>
</head>
<body>
  <h1>Orb — Multi-Network Telemetry Report</h1>
  <div class="meta">Generated ${escapeHtml(new Date().toLocaleString())}</div>
  <div class="cards">
    <div class="card"><div class="label">Total Hosts</div><div class="val">${filteredHosts.length}</div></div>
    <div class="card"><div class="label">Online</div><div class="val" style="color:#22d3a7">${online}</div></div>
    <div class="card"><div class="label">Degraded</div><div class="val" style="color:#f59e0b">${degraded}</div></div>
    <div class="card"><div class="label">Offline</div><div class="val" style="color:#f43f5e">${offline}</div></div>
  </div>
  <table>
    <thead>
      <tr><th>Network</th><th>IP Address</th><th>Host / Alias</th><th>Status</th><th>Vendor / MAC</th><th>RTT (Last / Avg / P95)</th><th>Jitter</th><th>Loss</th><th>Open Ports</th></tr>
    </thead>
    <tbody>
      ${filteredHosts
        .map((h) => {
          const net = escapeHtml(netMap.get(h.networkId)?.name || h.networkId);
          const name = escapeHtml(h.alias || h.hostname || '—');
          const vendorMac = escapeHtml([h.vendor, h.mac].filter(Boolean).join(' · ') || '—');
          const rtt =
            h.stats.lastRttMs !== null
              ? `${h.stats.lastRttMs}ms / ${h.stats.avgRttMs ?? '—'}ms / ${h.stats.p95RttMs ?? '—'}ms`
              : '—';
          const ports = escapeHtml(
            h.ports
              .filter((p) => p.open)
              .map((p) => `${p.port}`)
              .join(', ') || '—',
          );
          return `<tr>
            <td>${net}</td>
            <td class="mono">${escapeHtml(h.ip)}</td>
            <td>${name}</td>
            <td><span class="pill ${h.status}">${h.status}</span></td>
            <td>${vendorMac}</td>
            <td class="mono">${rtt}</td>
            <td class="mono">${h.stats.jitterMs !== null ? `${h.stats.jitterMs}ms` : '—'}</td>
            <td class="mono">${h.stats.lossPct}%</td>
            <td class="mono">${ports}</td>
          </tr>`;
        })
        .join('')}
    </tbody>
  </table>
</body>
</html>`;

  return { extension: 'html', mime: 'text/html', content: html };
}

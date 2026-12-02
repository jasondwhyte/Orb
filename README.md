# Orb — Windows Multi-Network Ping, Discovery & Spatial Telemetry Observatory

**Orb** is a native-powered Windows desktop network observatory built for multi-network visibility, sub-millisecond ping telemetry, multi-protocol discovery, and live path diagnostics.

---

## Architecture

- **Native Win32 x64 Network Engine (`native/OrbEngine.cs` → `OrbEngine.exe`)**
  - Direct Win32 P/Invoke against `iphlpapi.dll`:
    - `IcmpSendEcho2Ex` / `IcmpSendEcho` with **source-IP / adapter binding**, custom payload size (`0–65000 B`), TTL (`1–255`), Don't Fragment (`DF`), and **QueryPerformanceCounter sub-millisecond RTT timing**.
    - `SendARP` parallel Layer-2 ARP sweeps (discovers firewalled LAN devices and MACs even when ICMP is dropped) + `GetIpNetTable` instant passive cache snapshots.
    - Real-time Windows NIC enumeration with live TX/RX throughput deltas, CIDR masks, gateways, DNS servers, link speed, and MTU.
    - Parallel staggered **MTR-style hop-by-hop traceroute** and **binary-search Path MTU discovery**.
  - Runs as a persistent 22 KB JSON-RPC sidecar with zero per-ping process-spawn overhead.
- **Multi-Protocol Discovery & Monitoring Core (`src/main/`)**
  - **Discovery Engines**: Win32 ARP + Win32 ICMP + **mDNS / Bonjour (`224.0.0.251:5353`)** + **SSDP / UPnP (`239.255.255.250:1900` XML metadata)** + **NetBIOS NBSTAT (`UDP 137`)** + Reverse DNS (`PTR`) + **Tailscale Mesh peer discovery** + **Concurrent TCP Port Scanner with Banner Grabbing & HTTPS TLS Certificate Expiry Inspection**.
  - **Multi-Mode Continuous Probes**: ICMP Echo, TCP Connect, HTTP(S) Timing Waterfall (DNS/TCP/TLS/TTFB + status + cert expiry), and DNS Query Latency — with per-host intervals (`250ms–60s`), RFC 3550 jitter, P95, rolling loss %, and uptime %.
  - **SQLite Persistence (`node:sqlite`)**: Stores networks, host inventory, time-series probe history, events, alert rules, baseline snapshots, and preferences in `%APPDATA%\orb-network-observatory\data\orb.db`.
- **Spatial Telemetry Desktop UI (`src/renderer/`)**
  - **1 · Orbital Radar**: 60fps HiDPI interactive spatial canvas with 3 morphable layouts (**Orbital Radar** where radial distance = live logarithmic RTT, **Constellation Clusters** per network/gateway, and **Latency Spectrum** parallel lanes), live phased-array sonar sweep beam, pulse packets, zoom/pan, hover reticle, and right-click actions.
  - **2 · Pulse Matrix**: High-density multi-network ping wall with inline per-host latency strips and a **Synchronized 6-Host Split Oscilloscope** with crosshair scrub.
  - **3 · Discovery Lab**: Live Windows NIC cockpit with TX/RX sparklines, Discovery Pipeline Studio (`Quick` / `Standard` / `Deep Audit` / `Stealth` / `Custom`), and multi-subnet/VLAN scope manager.
  - **4 · Path Radar**: Continuous live MTR traceroute with bottleneck detection, Path MTU binary discovery, Custom ICMP Burst, HTTP(S)/TLS Timing Waterfall, and Multi-Resolver DNS Benchmark.
  - **5 · Events, Alerts & Baseline Diff**: Real-time audit timeline, configurable Alert Rules (Windows native Toast notifications, synthesized Web Audio cues, Discord/Slack/Teams/Generic JSON webhooks), and point-in-time **Network Baseline Snapshots & Drift Diff**.
  - **6 · Windows Native Integrations**: Frameless desktop chrome, dynamic **Windows System Tray** icon, **Always-on-Top Floating Mini-HUD (`Ctrl+H`)**, `Ctrl+K` Command Palette, Wake-on-LAN, one-click RDP/SSH/SMB/Browser launchers, 4 precision themes, and CSV/JSON/Markdown/HTML report exports.

---

## Quick Start (Windows 10 / 11 x64)

### Prerequisites
- Windows 10 or Windows 11 (x64) — uses built-in Windows `.NET Framework 4.x` `csc.exe` to compile the native Win32 probe engine automatically.
- Node.js 22+ and `pnpm`

### Install & Run

```powershell
pnpm install
pnpm start
```

### Development Mode (Hot Reload)

```powershell
pnpm dev
```

### Build & Test

```powershell
pnpm run typecheck
pnpm run build
pnpm test
```

### Package & Install on Windows

```powershell
pnpm run package:nsis
pnpm run install:local
```

This builds `release\Orb Setup 1.0.0.exe` and installs **Orb** per-user into `%LOCALAPPDATA%\Programs\Orb\` with Start Menu & Desktop shortcuts and Windows Installed Apps uninstaller registration.

---

## Keyboard Shortcuts

| Shortcut | Action |
| --- | --- |
| `Ctrl+K` | Open Command Palette |
| `1` – `6` | Switch views (Radar, Matrix, Discovery, Path, Events, Settings) |
| `Space` | Pause / Resume continuous monitoring |
| `Ctrl+H` | Toggle Always-on-Top Floating Mini-HUD |
| `Ctrl+Shift+S` | Sweep all enabled networks |
| `Esc` | Close modal or Host Inspector drawer |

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
- Node.js 22.12+ and `pnpm`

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
pnpm test          # unit tests; run anywhere (uses a fake engine)
pnpm test:native   # also compiles OrbEngine.exe and runs the live Win32 engine tests (Windows only)
```

CI (`.github/workflows/ci.yml`) runs the type check, unit tests and JS builds on Linux, and the full build plus live engine tests on `windows-latest`.

### Scanning behaviour

Orb only sends active traffic (ICMP/ARP sweeps, port scans) when you ask it to:

- Networks found on your adapters start with **periodic sweeps off**. Turn them on per network in **Discovery Lab → Auto-Rescan**.
- **Discovery on startup** is off by default (**Engine Options**). At launch Orb only reads the Windows ARP cache.
- The default sweep profile does not port-scan; use **Deep Audit** or a custom profile for that.
- A sweep covers at most 4,096 addresses (a /20). Larger ranges are cut, and an event says which part was covered. Adapter subnets larger than /22 are swept as the /24 around this PC; ranges you add yourself are swept as typed.
- Sweeps run in batches of 256 addresses with a live count of devices found. **Stop** (Discovery Lab, or the sweep button in the sidebar) ends the sweep after the current batch and keeps what it found. A stopped first sweep still counts as the silent baseline.
- The first sweep of a network is its baseline; "new device" alerts start from the next sweep.
- Networks that appear while Orb is running (Wi-Fi, VPN, dock) are picked up automatically. Hosts on a network whose adapter is down are paused instead of being reported offline.

Upgrading from 0.1.0 turns off the old defaults (10-minute sweeps on adapter networks, discovery at startup) once; intervals you changed yourself are kept.

### Alerts

- Each alert fires once when a problem starts and once when it clears.
- **Quiet hours** (Engine Options) hold back Windows toasts and sounds in a nightly window. Alerts still appear in Events, and webhooks still fire. Tick **Still notify for critical alerts** to let outages through.
- The bell in a device's inspector snoozes its alerts for 1 hour to 7 days, or mutes them until you turn them back on. If the device is still down when the snooze ends, you get the alert then.
- **Slow above (ms)** in a device's probe settings replaces the global "degraded" latency and the latency alert threshold for that device, e.g. 250 ms for a server overseas.

### History

- Every probe result is kept for 24 hours by default (**Engine Options → Every probe**). The 1H, 6H and 24H charts use these.
- Orb also keeps an hourly summary per device (probes sent and answered, average/min/max latency) for 90 days by default (**Hourly summaries**). The 7D and 30D charts and the uptime figure use these.
- Upgrading builds the summaries from the probe results already stored.

### IPv6

- Monitors, ad-hoc pings and traceroutes accept IPv6 addresses (and names that only have IPv6 addresses). Windows picks the IPv6 source address; the source-adapter option applies to IPv4 only.
- Orb reads the Windows IPv6 neighbour cache every minute and after each sweep, and lists each device's IPv6 addresses (global first) under **Fingerprint & Identity**. This is passive: matching is by MAC, and a MAC shared by several devices is skipped.
- Sweeps and Path MTU discovery are IPv4-only. An IPv6 subnet is too large to sweep.

### Security model

The UI runs in a sandboxed renderer and only talks to the main process through the `window.orb` bridge.

- The main process answers IPC only from Orb's own top-level window, and validates every argument (targets, ports, URLs, sizes) before it reaches the probe engine.
- Windows can't navigate away from Orb, open new windows, or embed webviews. Web links open in your default browser.
- The packaged CSP allows no inline or remote scripts. Only the dev server relaxes it, for hot reload.
- Browser permissions are denied except clipboard write (used by "copy" buttons).
- The packaged `Orb.exe` has Electron fuses set: no `ELECTRON_RUN_AS_NODE`, no `NODE_OPTIONS`, no `--inspect`, app code only from `app.asar`, cookie encryption on. CI checks the fuses and smoke-launches the packaged app.

### Package & Install on Windows

```powershell
pnpm run package:nsis
pnpm run install:local
```

This builds `release\Orb-Setup-<version>.exe` and installs **Orb** per-user into `%LOCALAPPDATA%\Programs\Orb\` with Start Menu & Desktop shortcuts and Windows Installed Apps uninstaller registration.

### Silent updates

Release builds of the installer update themselves in the background and install the new version when Orb closes, with no prompts. Store installs are updated by the Store instead. [docs/UPDATES.md](docs/UPDATES.md) covers the one-time setup, how each release is published, and how updates are verified.

### Microsoft Store

Orb can ship through the Microsoft Store, which signs the package for free and keeps Store installs updated. `pnpm run package:store` builds the `.appx` on Windows, and the **Store package** workflow builds the real upload once the Partner Center identity is saved as repository variables. [docs/STORE.md](docs/STORE.md) walks through the setup and each release.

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

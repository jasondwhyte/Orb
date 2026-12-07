# Orb privacy policy

_Draft. Last updated: December 2026._

Orb is a network monitor that runs on your Windows PC. It has no account, no analytics and no telemetry, and it doesn't send
anything about you or your network to its developer.

## What Orb stores

Orb keeps its data in a database on your PC, in your Windows user profile:

- The networks and devices you monitor or that Orb discovers: IP and MAC addresses, host names, vendor names, open ports and
  service banners, and any names, tags or notes you add.
- Latency and packet-loss measurements for those devices: every probe for a day by default, and hourly summaries for 90 days.
- Alerts and your settings.

You can change how long history is kept in Settings and remove devices or networks at any time. Uninstalling the Microsoft Store
version removes its data. The direct-download version leaves it in `%APPDATA%\orb-network-observatory`, which you can delete.

## What Orb sends over the network

- **Probes** (ping, TCP, HTTP or DNS checks) to the devices you monitor. To measure your internet connection, a new install also
  pings three public DNS servers (1.1.1.1, 8.8.8.8 and 9.9.9.9) and loads https://github.com every few seconds. You can remove them.
- **Discovery traffic** on your local networks, such as ARP, ping sweeps, mDNS and SSDP, only for networks you turn scanning on for,
  or when you start a scan.
- **Tools you run yourself**, such as traceroute, Path MTU, HTTP timing and the DNS benchmark (which asks several public DNS
  servers to resolve the name you enter).
- **Update checks.** The direct-download version asks its download site (hosted on GitHub) a few times a day whether a newer
  version exists, and downloads it if so. The request carries nothing about you or your network. You can turn this off in
  Settings. The Microsoft Store version is updated by the Store instead.
- **Webhooks you set up.** If you add a webhook URL, Orb sends alert details (device name, address and what happened) to that URL.
  Apart from the items in this list, Orb sends nothing to third parties.

## Contact

Questions about this policy: open an issue at the project's repository, or contact the publisher through the Microsoft Store listing.

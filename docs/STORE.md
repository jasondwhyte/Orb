# Publishing Orb on the Microsoft Store

The Store route is free for individual developers, and Microsoft signs the package when it passes certification, so Store
installs get no SmartScreen warning and update automatically. The free signing covers Store installs only; the direct-download
installer stays unsigned
(it verifies its own updates another way, see [UPDATES.md](UPDATES.md)).

## One-time setup

1. **Developer account.** Register as an individual at Partner Center ([free for individuals since September 2025](https://blogs.windows.com/windowsdeveloper/2025/09/10/free-developer-registration-for-individual-developers-on-microsoft-store/)).
2. **Reserve the name.** In Partner Center, choose *Apps and games > New product > MSIX or PWA app* and reserve a name. If "Orb" is taken, reserve another (for example "Orb Network Monitor").
3. **Copy the package identity.** Open the app, then *Product management > Product identity*, and note three values:
   - `Package/Identity/Name` (looks like `12345AnalogProblems.Orb`)
   - `Package/Identity/Publisher` (looks like `CN=1A2B3C4D-...`)
   - `Package/Properties/PublisherDisplayName`
4. **Save them in GitHub.** In the repository, open *Settings > Secrets and variables > Actions > Variables* and add:

   | Variable | Value |
   | --- | --- |
   | `STORE_IDENTITY_NAME` | `Package/Identity/Name` |
   | `STORE_PUBLISHER` | `Package/Identity/Publisher` (starts with `CN=`) |
   | `STORE_PUBLISHER_DISPLAY_NAME` | `Package/Properties/PublisherDisplayName` |
   | `STORE_DISPLAY_NAME` | Only if the reserved name isn't exactly `Orb` |

   These values are printed inside every Store package, so they are variables, not secrets.

## Each release

1. Raise `version` in `package.json`. The Store refuses a package whose version isn't higher than the last one.
2. Run **Actions > Store package > Run workflow**. It builds Orb, runs the tests, and uploads `orb-store-upload`.
3. Download that artifact and unzip it to get `Orb-<version>-store.appx`.
4. In Partner Center, start a submission and upload the `.appx` under *Packages*.

The first submission also needs:

- **Pricing and availability**: free, and the markets you want.
- **Properties**: category *Utilities & tools*. Orb needs no special hardware.
- **Age ratings**: the questionnaire. Orb has no user-generated content or purchases.
- **Store listing**: a description and at least one screenshot (Pulse Matrix and Orbital Radar work well).
- **Privacy policy URL**: Orb shows information about devices on the user's network, so give a URL. [PRIVACY.md](../PRIVACY.md) is a draft you can publish (a public gist or GitHub Pages works).
- **Restricted capability `runFullTrust`**: every packaged desktop app declares it. When Partner Center asks why, a suitable answer is: *"Orb is a desktop network monitor built with Electron. It runs a bundled helper, OrbEngine.exe, that uses the Windows ICMP and ARP APIs to measure latency and find devices on the user's own networks."*

Certification usually takes one to three business days. After that, Store installs update on their own whenever a new submission passes.

## Notes

- **Separate data.** Windows keeps a Store install's settings and history apart from a direct-download install, so the two don't share devices or history.
- **Building locally.** On Windows, `pnpm run package:store` makes an unsigned test package with a placeholder publisher. Installing it needs Developer Mode, or signing it with a test certificate the way CI does (see the *Install and launch the Store package* step in `.github/workflows/ci.yml`).
- **What CI checks.** Every Windows CI run builds a Store package with a throwaway test identity, signs it with a self-signed certificate trusted only on that runner, installs it, launches it through its package identity, and checks that both Orb and its probe engine are running.

# Silent updates for the direct-download build

Orb ships two ways, and each keeps itself up to date without asking the user anything:

- **Microsoft Store install.** Windows updates it. Orb's own updater is switched off there.
- **Direct-download installer.** Orb checks a download folder a few times a day, downloads a newer installer in the
  background, and installs it silently when Orb closes. If the PC shut down first, it installs at the next launch and Orb
  opens on the new version. Settings > Updates shows the status, has a switch to turn this off, and a
  *Restart and update now* button for the impatient.

A copy only updates itself if it was built by the **Direct-download release** workflow below and installed with its
installer. Development builds, unpacked folders and installers built without the settings below never check for updates.

## How an update is trusted

The installer isn't code-signed (see [STORE.md](STORE.md) for why the Store is the signed route), so Orb doesn't trust the
download host. Every release has an `update.json` that names the installer's version, size and SHA-512 and is signed with an
Ed25519 key that only you hold. Orb has the public half built in and runs an installer only if the signed hash matches, the
version is higher than its own, and the file hasn't changed on disk since. Someone who takes over the download repository
can't make Orb install anything without your private key.

## One-time setup

1. **Make the downloads repository.** Create a *public* GitHub repository that will only hold releases, for example
   `analogproblems/orb-downloads`. It needs no code.
2. **Make the signing key.** On your own machine, in this repository, run:

   ```powershell
   pnpm run update:keys
   ```

   It prints a public key and a private key. Store the private key in your password manager. **If it is lost, installed
   copies can never be updated again** (users would have to reinstall by hand), and anyone who gets it can sign updates.
3. **Save the settings in GitHub.** In this repository, open *Settings > Secrets and variables > Actions*.

   | Kind | Name | Value |
   | --- | --- | --- |
   | Variable | `UPDATE_FEED_URL` | `https://github.com/<owner>/<downloads-repo>/releases/latest/download/` |
   | Variable | `UPDATE_PUBLIC_KEY` | the public key |
   | Secret | `UPDATE_SIGNING_KEY` | the private key |

## Each release

1. Raise `version` in `package.json` (plain `x.y.z`) and merge it.
2. Run **Actions > Direct-download release > Run workflow**, then download its `orb-direct-release` artifact and unzip it.
   It holds `Orb-Setup-<version>.exe` and `update.json`.
3. In the downloads repository, create a release tagged `v<version>` and attach **both files**, with their names unchanged.
   Publish it as the latest release (not a draft or pre-release).

Installed copies pick it up within a few hours and switch over the next time they close. To hold a release back, leave it
as a draft; to withdraw one, delete it or publish a higher version, since Orb never installs a lower version than its own.

## Good to know

- **The first build with updates has to be installed by hand.** Copies installed before this feature, or from a local
  `pnpm run package:nsis`, have no update feed built in.
- **All-users installs.** The installer lets people install for everyone on the PC. Updating such a copy needs
  administrator rights, so it never happens silently: Settings shows the update and the button runs the installer normally.
- **Changing the download address later.** The feed address is built into each copy. To move it, publish one more release at
  the old address whose build carries the new `UPDATE_FEED_URL`.
- **Renaming the app.** The updater takes names from `package.json`, so a rename needs no change here. Keep the
  installer's file name free of spaces.
- **Proof it works.** `scripts/update-e2e.ps1` installs a real build on Windows, serves a newer one from a local feed, and
  checks that the app updates itself both on *Restart and update now* and at the next launch. Windows CI runs it on every
  pull request.

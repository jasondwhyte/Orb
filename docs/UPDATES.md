# Silent updates for the direct-download build

Orb ships two ways, and each keeps itself up to date without asking the user anything:

- **Microsoft Store install.** Windows updates it. Orb's own updater is switched off there.
- **Direct-download installer.** Orb checks a download folder a few times a day, downloads a newer installer in the
  background, and installs it silently when Orb closes. If the PC shut down first, it installs at the next launch and Orb
  opens on the new version. Settings > Updates shows the status, has a switch to turn this off, and a
  *Restart and update now* button for the impatient.

A copy only updates itself if it was built by the **Direct-download release** workflow below and installed with its
installer for the current user. Development builds, unpacked folders and installers built without the settings below never check for updates.

## How an update is trusted

The installer isn't code-signed (see [STORE.md](STORE.md) for why the Store is the signed route), so Orb doesn't trust the
download host. Every release has an `update.json` that names the installer's version, size and SHA-512 and is signed with an
Ed25519 key that only you hold. Orb has the public half built in and runs an installer only if the signed hash matches, the
version is higher than its own, and the file hasn't changed on disk since. Someone who takes over the
download location can't make Orb install anything without your private key. The release workflow keeps that key in a
separate job that runs only the signing script, never the build or its dependencies.

## One-time setup

Updates are downloaded from this repository's GitHub Releases, so **the repository has to be public**: an installed copy
can't sign in to a private one.

1. **Make the signing key.** On your own machine, in this repository, run:

   ```powershell
   pnpm run update:keys
   ```

   It prints a public key and a private key. Store the private key in your password manager. **If it is lost, installed
   copies can never be updated again** (users would have to reinstall by hand), and anyone who gets it can sign updates.
2. **Save both halves in GitHub.** In this repository, open *Settings > Secrets and variables > Actions*.

   | Kind | Name | Value |
   | --- | --- | --- |
   | Variable | `UPDATE_PUBLIC_KEY` | the public key |
   | Secret | `UPDATE_SIGNING_KEY` | the private key |

   To serve updates from somewhere else, also set the variable `UPDATE_FEED_URL` to an https folder address ending in `/`.
   That folder must hold `update.json` and the installer.

## Each release

1. Raise `version` in `package.json` (plain `x.y.z`) and merge it. The workflow refuses to run for a version that is
   already tagged, already has a release or draft, or isn't higher than every earlier one.
2. Run **Actions > Direct-download release > Run workflow**. It builds and tests Orb, signs the manifest, and creates a
   **draft** release `v<version>` holding `Orb-Setup-<version>.exe` and `update.json`.
3. Open the draft under *Releases*, check it, and press **Publish release**. Keep it marked as the latest release, and
   don't rename the two files.

Installed copies pick it up within a few hours and switch over the next time they close. Nothing reaches users while the
release is a draft. To withdraw a release, delete it (the one before becomes the latest again): copies that had downloaded
it but not yet installed it drop it at their next check. Orb never installs a version that isn't higher than its own, so
copies that already updated stay where they are until a higher version is published.

## Good to know

- **The first build with updates has to be installed by hand.** Copies installed before this feature, or from a local
  `pnpm run package:nsis`, have no update feed built in.
- **All-users installs.** The installer lets people install for everyone on the PC. Updating such a copy needs
  administrator rights, so it never happens silently: Settings shows the update and the button runs the installer normally.
- **Moving or renaming the repository.** The download address is built into each copy. GitHub redirects the old address
  after a transfer or rename, so installed copies keep updating, as long as nobody creates a new repository under the old
  name.
- **Renaming the app.** The updater takes names from `package.json`, so a rename needs no change here. Keep the
  installer's file name free of spaces.
- **Proof it works.** `scripts/update-e2e.ps1` installs a real build on Windows, serves a newer one from a local feed, and
  checks that the app updates itself both when it is closed and at the next launch after being killed. Windows CI runs it on every
  pull request.

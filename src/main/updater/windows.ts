/**
 * Two questions the updater can only answer by asking Windows. Each shells out to a tool that ships with
 * Windows, because the main process has no native modules. The parsing is separate so it can be tested anywhere.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PER_USER_UNINSTALL_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall';

/**
 * True when an exported registry branch has an uninstall entry whose uninstaller lives in `installDir`.
 * `regText` is the text of a .reg file, where backslashes and quotes inside values are escaped.
 */
export function uninstallEntriesMention(regText: string, installDir: string): boolean {
  const wanted = `"${installDir.replace(/[\\/]+$/, '')}\\`.toLowerCase();
  for (const line of regText.split(/\r?\n/)) {
    const m = /^"(?:Quiet)?UninstallString"="(.*)"\s*$/i.exec(line);
    if (!m) continue;
    const value = m[1].replace(/\\(["\\])/g, '$1').toLowerCase();
    if (value.startsWith(wanted)) return true;
  }
  return false;
}

/**
 * Was this copy installed for the current user only? The installer registers a per-user install under
 * HKEY_CURRENT_USER and an all-users install under HKEY_LOCAL_MACHINE, whoever is running the app now and
 * whatever they are allowed to write. Anything that can't be confirmed counts as "not per-user".
 */
export function isPerUserInstall(installDir: string): boolean {
  if (process.platform !== 'win32') return false;
  // "reg export" writes UTF-16, so user names outside the console's code page survive.
  const tmp = path.join(os.tmpdir(), `update-scope-${process.pid}-${Date.now()}.reg`);
  try {
    execFileSync('reg.exe', ['export', PER_USER_UNINSTALL_KEY, tmp, '/y'], { stdio: 'ignore', timeout: 10_000, windowsHide: true });
    return uninstallEntriesMention(fs.readFileSync(tmp, 'utf16le'), installDir);
  } catch {
    return false;
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/** True when `tasklist /FO CSV /NH` output lists a process with this image name. */
export function tasklistShows(output: string, imageName: string): boolean {
  const wanted = `"${imageName.toLowerCase()}"`;
  return output.split(/\r?\n/).some((line) => line.toLowerCase().startsWith(wanted));
}

/** Is a program with this file name running right now? False when that can't be determined. */
export function isProcessRunning(imageName: string): boolean {
  if (process.platform !== 'win32') return false;
  try {
    const out = execFileSync('tasklist.exe', ['/FI', `IMAGENAME eq ${imageName}`, '/FO', 'CSV', '/NH'], {
      encoding: 'utf8',
      timeout: 10_000,
      windowsHide: true,
    });
    return tasklistShows(out, imageName);
  } catch {
    return false;
  }
}

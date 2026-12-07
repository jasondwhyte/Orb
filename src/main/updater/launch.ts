import { spawn } from 'node:child_process';

/**
 * Starts a program that keeps running after this process exits. Throws if it could not be started, for
 * example because it is missing or security software blocks it, so the caller never quits the app to make
 * way for an installer that isn't running.
 */
export function launchDetached(file: string, args: string[]): void {
  const child = spawn(file, args, { detached: true, stdio: 'ignore' });
  // Node reports a failed start twice: no pid straight away, and an 'error' event later that must be handled.
  let failure: Error | undefined;
  child.on('error', (err) => {
    failure = err;
  });
  if (child.pid === undefined) throw failure ?? new Error(`could not start ${file}`);
  child.unref();
}

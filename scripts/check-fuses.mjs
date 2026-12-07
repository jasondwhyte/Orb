#!/usr/bin/env node
/**
 * Fails unless a packaged Orb.exe has the Electron fuses that package.json's build.electronFuses asks for.
 * `electron-fuses read` only prints the fuses and always exits 0, so it can't catch a build that lost them.
 *
 * Usage: node scripts/check-fuses.mjs release/win-unpacked/Orb.exe
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fuses from '@electron/fuses';

const { getCurrentFuseWire, FuseV1Options } = fuses;

/** Byte values of a fuse in the wire (@electron/fuses FuseState, which the package does not export). */
export const FUSE_ON = 49;
export const FUSE_OFF = 48;
const STATE_NAMES = { 48: 'off', 49: 'on', 114: 'removed', 144: 'inherit' };

/** electron-builder's camelCase fuse names (runAsNode) to the wire's option names (RunAsNode). */
export function fuseOptionName(builderKey) {
  return builderKey.charAt(0).toUpperCase() + builderKey.slice(1);
}

/**
 * Compare a fuse wire (as getCurrentFuseWire returns it) with the expected settings.
 * Returns one line per fuse that isn't set as expected; an empty list means the binary is correct.
 */
export function checkFuseWire(wire, expected) {
  const problems = [];
  if (String(wire.version) !== '1') problems.push(`Unknown fuse wire version ${wire.version}`);
  for (const [key, want] of Object.entries(expected)) {
    const name = fuseOptionName(key);
    const index = FuseV1Options[name];
    if (typeof index !== 'number') {
      problems.push(`${key}: not a fuse this version of @electron/fuses knows`);
      continue;
    }
    const state = wire[index];
    const wantState = want ? FUSE_ON : FUSE_OFF;
    if (state !== wantState) {
      problems.push(`${name}: expected ${want ? 'on' : 'off'}, found ${STATE_NAMES[state] ?? (state === undefined ? 'missing' : state)}`);
    }
  }
  return problems;
}

export function expectedFuses(packageJsonPath) {
  const pkg = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));
  const expected = pkg.build?.electronFuses;
  if (!expected || Object.keys(expected).length === 0) throw new Error('package.json has no build.electronFuses');
  return expected;
}

async function main() {
  const exe = process.argv[2];
  if (!exe) {
    console.error('Usage: node scripts/check-fuses.mjs <path to Orb.exe>');
    process.exit(2);
  }
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const expected = expectedFuses(path.join(root, 'package.json'));
  const wire = await getCurrentFuseWire(exe);
  for (const key of Object.keys(expected)) {
    const name = fuseOptionName(key);
    console.log(`${name.padEnd(40)} ${STATE_NAMES[wire[FuseV1Options[name]]] ?? 'missing'}`);
  }
  const problems = checkFuseWire(wire, expected);
  if (problems.length > 0) {
    console.error(`\n${exe} does not have the fuses package.json asks for:\n  ${problems.join('\n  ')}`);
    process.exit(1);
  }
  console.log(`\nAll ${Object.keys(expected).length} fuses are set as package.json asks.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs script without type declarations
import { releaseVersionProblems, remoteTags } from '../scripts/check-release-version.mjs';

const ROOT = path.resolve(__dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts', 'check-release-version.mjs');
const VERSION: string = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-release-version-'));

/** A throwaway git repository carrying the given tags, to stand in for the remote. */
function remoteWithTags(name: string, tags: string[]): string {
  const repo = path.join(dir, name);
  fs.mkdirSync(repo);
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
      cwd: repo,
      stdio: 'pipe',
      // Without git's own variables, so a run from inside a git hook can't point these commands at the real repository.
      env: Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))),
    });
  git('init', '-q');
  git('commit', '-q', '--allow-empty', '-m', 'first');
  for (const tag of tags) git('-c', 'tag.gpgsign=false', 'tag', tag);
  return repo;
}

function runCheck(remote: string): { code: number; out: string } {
  try {
    const out = execFileSync(process.execPath, [SCRIPT, '--remote', remote], { cwd: ROOT, encoding: 'utf8', stdio: 'pipe' });
    return { code: 0, out };
  } catch (err) {
    const e = err as { status: number; stdout: string; stderr: string };
    return { code: e.status, out: e.stdout + e.stderr };
  }
}

function bump(version: string, part: 0 | 1 | 2, by: number): string {
  const parts = version.split('.').map(Number);
  parts[part] += by;
  return parts.join('.');
}

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('release version check (gate in the Direct-download release workflow)', () => {
  it('accepts a version higher than every tag', () => {
    expect(releaseVersionProblems('0.1.1', ['v0.1.0'])).toEqual([]);
    expect(releaseVersionProblems('0.1.0', [])).toEqual([]);
    expect(releaseVersionProblems('0.10.0', ['v0.9.9', 'v0.2.0'])).toEqual([]);
  });

  it('refuses a version whose tag already exists', () => {
    // The first release run: package.json still said 0.1.0 while v0.1.0 pointed at code from before the updater.
    const problems = releaseVersionProblems('0.1.0', ['v0.1.0']);
    expect(problems.join('\n')).toContain('The tag v0.1.0 already exists');
  });

  it('refuses a version that is lower than one already tagged', () => {
    const problems = releaseVersionProblems('0.1.5', ['v0.1.0', 'v0.2.0']);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('not higher than 0.2.0');
  });

  it('refuses a version that already has a release or draft', () => {
    const problems = releaseVersionProblems('0.1.1', ['v0.1.0'], ['v0.1.1']);
    expect(problems.join('\n')).toContain('A release (or draft) for v0.1.1 already exists');
  });

  it('refuses versions that are not plain x.y.z', () => {
    for (const bad of ['1.2', '1.2.3-beta', 'v1.2.3', '', undefined]) {
      expect(releaseVersionProblems(bad, [])).toHaveLength(1);
    }
  });

  it('ignores tags that are not versions', () => {
    expect(releaseVersionProblems('0.1.1', ['nightly', 'v2-experiment', 'store-9.9.9'])).toEqual([]);
  });

  it('reads the tags of a git remote', () => {
    const remote = remoteWithTags('tags', ['v0.0.1', 'nightly']);
    expect(remoteTags(remote, ROOT).sort()).toEqual(['nightly', 'v0.0.1']);
  });

  it('as a command, passes when the remote has only lower versions', () => {
    const result = runCheck(remoteWithTags('lower', ['v0.0.1']));
    expect(result.out).toContain(`Version ${VERSION} is free to release`);
    expect(result.code).toBe(0);
  });

  it("as a command, fails when package.json's version is already tagged", () => {
    const result = runCheck(remoteWithTags('same', [`v${VERSION}`]));
    expect(result.code).toBe(1);
    expect(result.out).toContain(`::error::The tag v${VERSION} already exists`);
  });

  it('as a command, fails when a higher version is already tagged', () => {
    const result = runCheck(remoteWithTags('higher', [`v${bump(VERSION, 1, 1)}`]));
    expect(result.code).toBe(1);
    expect(result.out).toContain('is not higher than');
  });

  it('as a command, fails when the remote cannot be read', () => {
    const result = runCheck(path.join(dir, 'no-such-remote'));
    expect(result.code).toBe(1);
  });
});

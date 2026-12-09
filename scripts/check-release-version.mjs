/**
 * Fails unless package.json's version can be released: plain x.y.z, higher than every version already tagged, and
 * not already on a release (drafts included). Run by the Direct-download release workflow before it builds anything.
 *
 * A release whose tag already exists gets attached to that old tag's commit, and installed copies only ever move
 * to a higher version, so a release that isn't higher than the last one would never reach anyone.
 *
 * Usage: node scripts/check-release-version.mjs [--remote origin] [--releases]
 *   --remote    the git remote (or address) whose tags count; default origin
 *   --releases  also look at the GitHub releases of $GITHUB_REPOSITORY, using $GH_TOKEN. Drafts are only visible
 *               to a token that may write to the repository.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

function parse(version) {
  const m = /^(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/.exec(version ?? '');
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function compare(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  return 0;
}

/**
 * What stops `version` from being released, given the tag names that already exist and the tag names of existing
 * releases. Returns one line per problem; an empty list means the version is free to use.
 */
export function releaseVersionProblems(version, tags = [], releaseTags = []) {
  const wanted = parse(version);
  if (!wanted) return [`package.json version must be plain x.y.z, got "${version}"`];
  const problems = [];
  const tag = `v${version}`;
  if (tags.includes(tag)) {
    problems.push(`The tag ${tag} already exists, so this release would be attached to the old code that tag points at.`);
  }
  if (releaseTags.includes(tag)) {
    problems.push(`A release (or draft) for ${tag} already exists. Delete it first if it should be replaced.`);
  }
  let highest = null;
  for (const name of [...tags, ...releaseTags]) {
    const other = parse(name.replace(/^v/, ''));
    if (other && (!highest || compare(other, highest) > 0)) highest = other;
  }
  if (highest && compare(wanted, highest) <= 0) {
    problems.push(
      `Version ${version} is not higher than ${highest.join('.')}, which is already tagged. ` +
        'Installed copies only update to a higher version: raise "version" in package.json and merge it first.',
    );
  }
  return problems;
}

/** Tag names on a git remote. */
export function remoteTags(remote, cwd) {
  const out = execFileSync('git', ['ls-remote', '--tags', '--refs', remote], { cwd, encoding: 'utf8' });
  return out
    .split('\n')
    .map((line) => line.split('\t')[1])
    .filter(Boolean)
    .map((ref) => ref.replace(/^refs\/tags\//, ''));
}

async function githubReleaseTags(repository, token) {
  const tags = [];
  for (let page = 1; page <= 20; page++) {
    const res = await fetch(`https://api.github.com/repos/${repository}/releases?per_page=100&page=${page}`, {
      headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error(`GitHub answered ${res.status} when listing releases`);
    const releases = await res.json();
    for (const release of releases) if (release.tag_name) tags.push(release.tag_name);
    if (releases.length < 100) break;
  }
  return tags;
}

async function main() {
  const args = process.argv.slice(2);
  const remoteFlag = args.indexOf('--remote');
  const remote = remoteFlag === -1 ? 'origin' : args[remoteFlag + 1];
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;

  const tags = remoteTags(remote, root);
  let releaseTags = [];
  if (args.includes('--releases')) {
    const { GITHUB_REPOSITORY, GH_TOKEN } = process.env;
    if (!GITHUB_REPOSITORY || !GH_TOKEN) throw new Error('--releases needs GITHUB_REPOSITORY and GH_TOKEN');
    releaseTags = await githubReleaseTags(GITHUB_REPOSITORY, GH_TOKEN);
  }

  const problems = releaseVersionProblems(version, tags, releaseTags);
  if (problems.length > 0) {
    for (const problem of problems) console.error(`::error::${problem}`);
    process.exit(1);
  }
  console.log(`Version ${version} is free to release (${tags.length} existing tags checked).`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(`::error::check-release-version: ${err.message}`);
    process.exit(1);
  });
}

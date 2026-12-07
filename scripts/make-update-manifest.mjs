// Writes the signed update.json that installed copies look for, next to an installer:
//
//   UPDATE_SIGNING_KEY=<private key> node scripts/make-update-manifest.mjs release/Orb-Setup-1.2.3.exe [--version 1.2.3]
//
// The version defaults to package.json's. If UPDATE_PUBLIC_KEY is set, the script also checks that it is the
// other half of the signing key, so a release can't go out signed with a key no installed copy trusts.
import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function fail(message) {
  console.error(`make-update-manifest: ${message}`);
  process.exit(1);
}

const args = process.argv.slice(2);
const versionFlag = args.indexOf('--version');
let version;
if (versionFlag !== -1) {
  version = args[versionFlag + 1];
  args.splice(versionFlag, 2);
} else {
  const pkgPath = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'package.json');
  version = JSON.parse(readFileSync(pkgPath, 'utf8')).version;
}
const [installer] = args;
if (!installer) fail('give the path of the installer');
if (!/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(version ?? '')) fail(`version must be plain x.y.z, got "${version}"`);

const file = path.basename(installer);
if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.exe$/.test(file)) {
  fail(`"${file}" must be an .exe named with letters, digits, dots, dashes and underscores only`);
}

const signingKey = process.env.UPDATE_SIGNING_KEY;
if (!signingKey) fail('set UPDATE_SIGNING_KEY to the private key from scripts/update-keys.mjs');
let privateKey;
try {
  privateKey = createPrivateKey({ key: Buffer.from(signingKey.trim(), 'base64'), format: 'der', type: 'pkcs8' });
} catch {
  fail('UPDATE_SIGNING_KEY is not a key made by scripts/update-keys.mjs');
}
if (privateKey.asymmetricKeyType !== 'ed25519') fail('UPDATE_SIGNING_KEY must be an Ed25519 key');

const publicKey = createPublicKey(privateKey);
const expectedPublic = process.env.UPDATE_PUBLIC_KEY?.trim();
if (expectedPublic && publicKey.export({ format: 'der', type: 'spki' }).toString('base64') !== expectedPublic) {
  fail('UPDATE_SIGNING_KEY and UPDATE_PUBLIC_KEY are not a pair; installed copies would reject this release');
}

const bytes = readFileSync(installer);
const manifest = {
  version,
  file,
  sha512: createHash('sha512').update(bytes).digest('base64'),
  size: statSync(installer).size,
};
const payload = Buffer.from(JSON.stringify(manifest), 'utf8');
const signature = sign(null, payload, privateKey);
if (!verify(null, payload, publicKey, signature)) fail('the signature did not verify');

const out = path.join(path.dirname(installer), 'update.json');
writeFileSync(out, `${JSON.stringify({ payload: payload.toString('base64'), signature: signature.toString('base64') })}\n`);
console.log(`Wrote ${out} for ${file} (version ${version}, ${manifest.size} bytes)`);

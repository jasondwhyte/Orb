// Makes the Ed25519 key pair that update manifests are signed with. Run it once, on your own machine:
//
//   node scripts/update-keys.mjs
//
// The public key goes into every release build (repository variable UPDATE_PUBLIC_KEY). The private key signs
// each release (repository secret UPDATE_SIGNING_KEY); keep a copy somewhere safe, because installed copies
// only accept updates signed with it. See docs/UPDATES.md.
import { generateKeyPairSync } from 'node:crypto';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const keys = {
  publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
  privateKey: privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'),
};

if (process.argv.includes('--json')) {
  process.stdout.write(`${JSON.stringify(keys)}\n`);
} else {
  process.stdout.write(
    [
      'UPDATE_PUBLIC_KEY (repository variable, safe to share):',
      `  ${keys.publicKey}`,
      '',
      'UPDATE_SIGNING_KEY (repository secret, never share or commit):',
      `  ${keys.privateKey}`,
      '',
    ].join('\n'),
  );
}

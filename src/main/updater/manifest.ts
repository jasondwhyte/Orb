/**
 * The signed description of a release that the direct-download build trusts.
 *
 * The installer is not code-signed, so the app only runs one whose hash is named in a manifest signed with the
 * project's Ed25519 update key. The public half is baked into the build; the private half never leaves the
 * release machine. A stolen download host can therefore serve nothing the app will install.
 */
import crypto from 'node:crypto';

export interface UpdateManifest {
  /** Plain x.y.z. */
  version: string;
  /** Installer file name, next to the manifest on the download host. */
  file: string;
  /** Base64 SHA-512 of the installer. */
  sha512: string;
  /** Installer size in bytes. */
  size: number;
}

/** What is published: the manifest as base64 JSON, and an Ed25519 signature over those exact bytes. */
export interface SignedManifest {
  payload: string;
  signature: string;
}

export const MANIFEST_NAME = 'update.json';
export const MAX_MANIFEST_BYTES = 64 * 1024;
export const MAX_INSTALLER_BYTES = 1024 * 1024 * 1024;

const VERSION_RE = /^(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/;
// A bare file name: no folders, no drive letters, nothing that could step out of the staging folder.
const FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.exe$/;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
/** An Ed25519 public key in SPKI DER form is always 44 bytes. */
const ED25519_SPKI_BYTES = 44;

export function parseVersion(version: string): [number, number, number] | null {
  const m = VERSION_RE.exec(version);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** True when `candidate` is a strictly higher x.y.z than `current`. Anything unparseable is never newer. */
export function isNewerVersion(candidate: string, current: string): boolean {
  const a = parseVersion(candidate);
  const b = parseVersion(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return false;
}

export function isValidPublicKey(publicKey: unknown): publicKey is string {
  if (typeof publicKey !== 'string' || !BASE64_RE.test(publicKey)) return false;
  if (Buffer.from(publicKey, 'base64').length !== ED25519_SPKI_BYTES) return false;
  try {
    return loadPublicKey(publicKey).asymmetricKeyType === 'ed25519';
  } catch {
    return false;
  }
}

function loadPublicKey(publicKey: string): crypto.KeyObject {
  return crypto.createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' });
}

function validateManifest(value: unknown): UpdateManifest {
  if (!value || typeof value !== 'object') throw new Error('Update manifest is not an object');
  const m = value as Record<string, unknown>;
  if (typeof m.version !== 'string' || !parseVersion(m.version)) throw new Error('Update manifest has no valid version');
  if (typeof m.file !== 'string' || !FILE_RE.test(m.file)) throw new Error('Update manifest names an unsafe file');
  if (typeof m.sha512 !== 'string' || !BASE64_RE.test(m.sha512) || Buffer.from(m.sha512, 'base64').length !== 64) {
    throw new Error('Update manifest has no valid SHA-512');
  }
  if (typeof m.size !== 'number' || !Number.isInteger(m.size) || m.size < 1 || m.size > MAX_INSTALLER_BYTES) {
    throw new Error('Update manifest has no valid size');
  }
  return { version: m.version, file: m.file, sha512: m.sha512, size: m.size };
}

/**
 * Checks the signature first and only then reads the contents, so nothing unsigned is ever interpreted.
 * Throws with a reason when the text is not a manifest signed by `publicKey`.
 */
export function verifySignedManifest(text: string, publicKey: string): UpdateManifest {
  if (text.length > MAX_MANIFEST_BYTES) throw new Error('Update manifest is too large');
  let envelope: Partial<SignedManifest>;
  try {
    envelope = JSON.parse(text) as Partial<SignedManifest>;
  } catch {
    throw new Error('Update manifest is not valid JSON');
  }
  if (!envelope || typeof envelope !== 'object') throw new Error('Update manifest is not an object');
  const { payload, signature } = envelope;
  if (typeof payload !== 'string' || !BASE64_RE.test(payload)) throw new Error('Update manifest has no payload');
  if (typeof signature !== 'string' || !BASE64_RE.test(signature)) throw new Error('Update manifest has no signature');

  const payloadBytes = Buffer.from(payload, 'base64');
  let signed: boolean;
  try {
    signed = crypto.verify(null, payloadBytes, loadPublicKey(publicKey), Buffer.from(signature, 'base64'));
  } catch {
    signed = false;
  }
  if (!signed) throw new Error('Update manifest signature does not match');

  let manifest: unknown;
  try {
    manifest = JSON.parse(payloadBytes.toString('utf8'));
  } catch {
    throw new Error('Update manifest payload is not valid JSON');
  }
  return validateManifest(manifest);
}

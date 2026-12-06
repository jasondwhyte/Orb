import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const outDir = path.resolve(process.cwd(), 'dist', 'assets');
fs.mkdirSync(outDir, { recursive: true });

// Minimal pure-Node PNG encoder for crisp anti-aliased Orb icons (no external image libs needed)
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0; // filter None
    rgba.copy(raw, y * stride + 1, y * width * 4, (y + 1) * width * 4);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
}

function renderOrbRgba(size, accentRgb = [34, 211, 167], secondaryRgb = [56, 189, 248]) {
  const buf = Buffer.alloc(size * size * 4);
  const cx = (size - 1) / 2;
  const cy = (size - 1) / 2;
  const maxR = size * 0.46;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const r = Math.hypot(dx, dy);
      const angle = Math.atan2(dy, dx);
      const idx = (y * size + x) * 4;

      if (r > maxR + 1.5) continue;

      // Smooth outer circle background (#090d16)
      const bgAlpha = Math.max(0, Math.min(1, maxR + 1.0 - r));
      let R = 9;
      let G = 13;
      let B = 22;
      let A = bgAlpha;

      // Subtle inner radial glow
      const normR = r / maxR;
      const glow = Math.exp(-normR * normR * 3.5);
      R += secondaryRgb[0] * glow * 0.25;
      G += secondaryRgb[1] * glow * 0.25;
      B += secondaryRgb[2] * glow * 0.25;

      // Outer precision ring
      const outerRingDist = Math.abs(r - maxR * 0.92);
      const outerRing = Math.max(0, 1 - outerRingDist / Math.max(1.1, size * 0.045));
      if (outerRing > 0) {
        const mix = (Math.sin(angle * 1.0 - 0.8) + 1) * 0.5;
        const rr = accentRgb[0] * mix + secondaryRgb[0] * (1 - mix);
        const gg = accentRgb[1] * mix + secondaryRgb[1] * (1 - mix);
        const bb = accentRgb[2] * mix + secondaryRgb[2] * (1 - mix);
        R = R * (1 - outerRing * 0.9) + rr * outerRing * 0.9;
        G = G * (1 - outerRing * 0.9) + gg * outerRing * 0.9;
        B = B * (1 - outerRing * 0.9) + bb * outerRing * 0.9;
      }

      // Middle orbital ring
      const midRingDist = Math.abs(r - maxR * 0.56);
      const midRing = Math.max(0, 1 - midRingDist / Math.max(0.85, size * 0.025));
      if (midRing > 0) {
        R = R * (1 - midRing * 0.45) + secondaryRgb[0] * midRing * 0.45;
        G = G * (1 - midRing * 0.45) + secondaryRgb[1] * midRing * 0.45;
        B = B * (1 - midRing * 0.45) + secondaryRgb[2] * midRing * 0.45;
      }

      // Radar sweep wedge around -45 deg
      let relAngle = angle - -Math.PI * 0.28;
      while (relAngle < -Math.PI) relAngle += Math.PI * 2;
      while (relAngle > Math.PI) relAngle -= Math.PI * 2;
      if (relAngle < 0 && relAngle > -1.15 && normR < 0.9) {
        const sweep = (1 + relAngle / 1.15) * 0.45;
        R = R * (1 - sweep) + accentRgb[0] * sweep;
        G = G * (1 - sweep) + accentRgb[1] * sweep;
        B = B * (1 - sweep) + accentRgb[2] * sweep;
      }

      // Orbiting satellite dot
      const satX = cx + Math.cos(-Math.PI * 0.28) * maxR * 0.56;
      const satY = cy + Math.sin(-Math.PI * 0.28) * maxR * 0.56;
      const satD = Math.hypot(x - satX, y - satY);
      const satAlpha = Math.max(0, 1 - satD / Math.max(1.5, size * 0.095));
      if (satAlpha > 0) {
        R = R * (1 - satAlpha) + 240 * satAlpha;
        G = G * (1 - satAlpha) + 253 * satAlpha;
        B = B * (1 - satAlpha) + 250 * satAlpha;
      }

      // Bright central core orb
      const coreR = maxR * 0.22;
      const coreAlpha = Math.max(0, Math.min(1, (coreR - r) / Math.max(0.9, size * 0.03) + 0.5));
      if (coreAlpha > 0) {
        R = R * (1 - coreAlpha) + accentRgb[0] * coreAlpha;
        G = G * (1 - coreAlpha) + accentRgb[1] * coreAlpha;
        B = B * (1 - coreAlpha) + accentRgb[2] * coreAlpha;
      }

      buf[idx] = Math.max(0, Math.min(255, Math.round(R)));
      buf[idx + 1] = Math.max(0, Math.min(255, Math.round(G)));
      buf[idx + 2] = Math.max(0, Math.min(255, Math.round(B)));
      buf[idx + 3] = Math.max(0, Math.min(255, Math.round(A * 255)));
    }
  }
  return buf;
}

function createIcoFromPngs(pngBuffers) {
  const count = pngBuffers.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // ICO
  header.writeUInt16LE(count, 4);

  let offset = 6 + count * 16;
  const dirEntries = [];
  for (const { size, buf } of pngBuffers) {
    const entry = Buffer.alloc(16);
    entry[0] = size >= 256 ? 0 : size;
    entry[1] = size >= 256 ? 0 : size;
    entry[2] = 0;
    entry[3] = 0;
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(buf.length, 8);
    entry.writeUInt32LE(offset, 12);
    dirEntries.push(entry);
    offset += buf.length;
  }

  return Buffer.concat([header, ...dirEntries, ...pngBuffers.map((p) => p.buf)]);
}

const sizes = [16, 32, 48, 64, 128, 256];
const pngs = sizes.map((s) => ({ size: s, buf: encodePng(s, s, renderOrbRgba(s)) }));
const orb256 = pngs.find((p) => p.size === 256).buf;
fs.writeFileSync(path.join(outDir, 'orb.ico'), createIcoFromPngs(pngs));
fs.writeFileSync(path.join(outDir, 'orb-256.png'), orb256);

// Keep renderer-bundled logo in sync for in-app branding & CI builds
const rendererAssetsDir = path.resolve(process.cwd(), 'src', 'renderer', 'assets');
fs.mkdirSync(rendererAssetsDir, { recursive: true });
fs.writeFileSync(path.join(rendererAssetsDir, 'orb-logo.png'), orb256);

// Tray status icons (healthy, degraded, critical)
fs.writeFileSync(path.join(outDir, 'tray-ok.png'), encodePng(32, 32, renderOrbRgba(32, [34, 211, 167], [56, 189, 248])));
fs.writeFileSync(path.join(outDir, 'tray-warn.png'), encodePng(32, 32, renderOrbRgba(32, [245, 158, 11], [251, 191, 36])));
fs.writeFileSync(path.join(outDir, 'tray-crit.png'), encodePng(32, 32, renderOrbRgba(32, [244, 63, 94], [251, 113, 133])));

// Microsoft Store (MSIX/AppX) tile images. electron-builder reads them from <buildResources>/appx,
// which package.json points at dist/build. Tiles sit on the manifest's dark backgroundColor, so the
// orb is drawn on a transparent canvas with the padding Windows expects for each tile.
function renderTile(width, height, orbFraction) {
  const orbSize = Math.round(Math.min(width, height) * orbFraction);
  const orb = renderOrbRgba(orbSize);
  const out = Buffer.alloc(width * height * 4);
  const ox = Math.floor((width - orbSize) / 2);
  const oy = Math.floor((height - orbSize) / 2);
  for (let y = 0; y < orbSize; y++) {
    orb.copy(out, ((oy + y) * width + ox) * 4, y * orbSize * 4, (y + 1) * orbSize * 4);
  }
  return encodePng(width, height, out);
}

const appxDir = path.resolve(process.cwd(), 'dist', 'build', 'appx');
fs.mkdirSync(appxDir, { recursive: true });
const tiles = [
  { name: 'StoreLogo', w: 50, h: 50, orb: 1 },
  { name: 'Square44x44Logo', w: 44, h: 44, orb: 0.86 },
  { name: 'Square150x150Logo', w: 150, h: 150, orb: 0.62 },
  { name: 'Wide310x150Logo', w: 310, h: 150, orb: 0.62 },
];
for (const t of tiles) {
  for (const scale of [100, 200]) {
    const f = scale / 100;
    fs.writeFileSync(path.join(appxDir, `${t.name}.scale-${scale}.png`), renderTile(t.w * f, t.h * f, t.orb));
  }
}

console.log('[Orb] Generated Windows .ico, tray status PNGs and Store tiles in dist/assets and dist/build/appx');

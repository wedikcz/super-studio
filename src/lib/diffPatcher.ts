import type { DiffHunk } from './contracts';

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/**
 * Pure deterministic SHA-256 helper for environments without async crypto
 * (or fallback when running synchronously in unit tests). Uses FNV-1a double-pass
 * expanded only when crypto.subtle is unavailable; in browsers use sha256Hex().
 */
export async function sha256Hex(text: string): Promise<string> {
  if (typeof globalThis.crypto !== 'undefined' && globalThis.crypto.subtle) {
    const data = new TextEncoder().encode(text);
    const digest = await globalThis.crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  // Compact pure-JS SHA-256 fallback for environments without Web Crypto subtle
  const K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];
  const rotr = (n: number, x: number) => (x >>> n) | (x << (32 - n));
  const bytes = new TextEncoder().encode(text);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(7, w[i - 15]) ^ rotr(18, w[i - 15]) ^ (w[i - 15] >>> 3);
      const s1 = rotr(17, w[i - 2]) ^ rotr(19, w[i - 2]) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0; let b = h1; let c = h2; let d = h3;
    let e = h4; let f = h5; let g = h6; let h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(6, e) ^ rotr(11, e) ^ rotr(25, e);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = rotr(2, a) ^ rotr(13, a) ^ rotr(22, a);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7].map((v) => v.toString(16).padStart(8, '0')).join('');
}

export function buildUnifiedDiffHunk(
  originalContent: string,
  updatedContent: string,
  description: string
): DiffHunk | null {
  if (originalContent === updatedContent) {
    return null;
  }
  const oldArr = originalContent.split('\n');
  const newArr = updatedContent.split('\n');

  let prefix = 0;
  while (prefix < oldArr.length && prefix < newArr.length && oldArr[prefix] === newArr[prefix]) {
    prefix += 1;
  }

  let oldSuffix = oldArr.length - 1;
  let newSuffix = newArr.length - 1;
  while (oldSuffix >= prefix && newSuffix >= prefix && oldArr[oldSuffix] === newArr[newSuffix]) {
    oldSuffix -= 1;
    newSuffix -= 1;
  }

  const oldSlice = oldArr.slice(prefix, oldSuffix + 1);
  const newSlice = newArr.slice(prefix, newSuffix + 1);
  const startLineOld = prefix + 1;

  return {
    hunkHeader: `@@ -${startLineOld},${oldSlice.length} +${startLineOld},${newSlice.length} @@`,
    startLineOld,
    oldLines: oldSlice,
    newLines: newSlice,
    description,
  };
}

export function validateHunkHeader(header: string): boolean {
  return HUNK_HEADER_RE.test(header);
}

export function applyUnifiedDiffHunks(
  originalContent: string,
  hunks: DiffHunk[]
): { content: string; appliedCleanly: boolean } {
  const lines = originalContent.split('\n');
  // Apply from bottom to top so earlier line numbers stay intact
  const sorted = [...hunks].sort((a, b) => b.startLineOld - a.startLineOld);

  for (const hunk of sorted) {
    if (!validateHunkHeader(hunk.hunkHeader)) {
      return { content: originalContent, appliedCleanly: false };
    }
    const idx = Math.max(0, hunk.startLineOld - 1);
    const existingSlice = lines.slice(idx, idx + hunk.oldLines.length);
    const exactMatch =
      existingSlice.length === hunk.oldLines.length &&
      existingSlice.every((line, i) => line === hunk.oldLines[i]);

    if (!exactMatch && hunk.oldLines.length > 0) {
      return { content: originalContent, appliedCleanly: false };
    }
    lines.splice(idx, hunk.oldLines.length, ...hunk.newLines);
  }

  return { content: lines.join('\n'), appliedCleanly: true };
}

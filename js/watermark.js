/**
 * Frequency-domain 2D DCT watermarking engine.
 *
 * Embeds a framed binary packet (Magic + Version + Length + UTF-8 Payload + CRC-16)
 * into the luminance (Y) channel of 8x8 image blocks using differential mid-frequency
 * DCT coefficient modulation, repeated cyclically across all blocks with soft-decision
 * majority voting on extraction.
 */

const MAGIC_0 = 0x46; // 'F'
const MAGIC_1 = 0x50; // 'P'
const VERSION = 0x01;

// Mid-frequency symmetric coefficient pair in 8x8 DCT block
const U1 = 2;
const V1 = 3;
const U2 = 3;
const V2 = 2;

const DEFAULT_STRENGTH = 24;
const MIN_DIM = 512;
const MAX_DIM = 1024;

// Precompute 8x8 orthonormal DCT-II basis matrix T
const T = (() => {
  const m = Array.from({ length: 8 }, () => new Float64Array(8));
  for (let u = 0; u < 8; u++) {
    const alpha = u === 0 ? Math.sqrt(1 / 8) : Math.sqrt(2 / 8);
    for (let x = 0; x < 8; x++) {
      m[u][x] = alpha * Math.cos(((2 * x + 1) * u * Math.PI) / 16);
    }
  }
  return m;
})();

function dct8x8(block, out, tmp) {
  // tmp = T * block
  for (let u = 0; u < 8; u++) {
    const tu = T[u];
    for (let y = 0; y < 8; y++) {
      let s = 0;
      for (let x = 0; x < 8; x++) {
        s += tu[x] * block[x * 8 + y];
      }
      tmp[u * 8 + y] = s;
    }
  }
  // out = tmp * T^T
  for (let u = 0; u < 8; u++) {
    for (let v = 0; v < 8; v++) {
      const tv = T[v];
      let s = 0;
      for (let y = 0; y < 8; y++) {
        s += tmp[u * 8 + y] * tv[y];
      }
      out[u * 8 + v] = s;
    }
  }
}

function idct8x8(coeffs, out, tmp) {
  // tmp = T^T * coeffs
  for (let x = 0; x < 8; x++) {
    for (let v = 0; v < 8; v++) {
      let s = 0;
      for (let u = 0; u < 8; u++) {
        s += T[u][x] * coeffs[u * 8 + v];
      }
      tmp[x * 8 + v] = s;
    }
  }
  // out = tmp * T
  for (let x = 0; x < 8; x++) {
    for (let y = 0; y < 8; y++) {
      let s = 0;
      for (let v = 0; v < 8; v++) {
        s += tmp[x * 8 + v] * T[v][y];
      }
      out[x * 8 + y] = s;
    }
  }
}

function crc16Ccitt(bytes) {
  let crc = 0xffff;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i] << 8;
    for (let b = 0; b < 8; b++) {
      if (crc & 0x8000) {
        crc = ((crc << 1) ^ 0x1021) & 0xffff;
      } else {
        crc = (crc << 1) & 0xffff;
      }
    }
  }
  return crc;
}

function buildPacket(payloadStr) {
  const payload = new TextEncoder().encode(payloadStr);
  if (payload.length === 0 || payload.length > 255) {
    throw new Error('Payload length must be between 1 and 255 bytes.');
  }

  const headerAndPayload = new Uint8Array(4 + payload.length);
  headerAndPayload[0] = MAGIC_0;
  headerAndPayload[1] = MAGIC_1;
  headerAndPayload[2] = VERSION;
  headerAndPayload[3] = payload.length;
  headerAndPayload.set(payload, 4);

  const crc = crc16Ccitt(headerAndPayload);
  const packet = new Uint8Array(headerAndPayload.length + 2);
  packet.set(headerAndPayload, 0);
  packet[headerAndPayload.length] = (crc >>> 8) & 0xff;
  packet[headerAndPayload.length + 1] = crc & 0xff;

  const bits = new Uint8Array(packet.length * 8);
  for (let i = 0; i < packet.length; i++) {
    for (let b = 0; b < 8; b++) {
      bits[i * 8 + b] = (packet[i] >>> (7 - b)) & 1;
    }
  }
  return bits;
}

/**
 * Compute target dimensions (multiple of 8, within [MIN_DIM, MAX_DIM]).
 */
export function computeWorkingDimensions(width, height) {
  let w = width;
  let h = height;

  const minSide = Math.min(w, h);
  if (minSide < MIN_DIM) {
    const scale = MIN_DIM / minSide;
    w = Math.round(w * scale);
    h = Math.round(h * scale);
  }

  const maxSide = Math.max(w, h);
  if (maxSide > MAX_DIM) {
    const scale = MAX_DIM / maxSide;
    w = Math.round(w * scale);
    h = Math.round(h * scale);
  }

  w = Math.max(8, Math.floor(w / 8) * 8);
  h = Math.max(8, Math.floor(h / 8) * 8);
  return { width: w, height: h };
}

/**
 * Compute Peak Signal-to-Noise Ratio (dB) between two RGBA buffers.
 */
export function computePsnr(origData, modData) {
  let mse = 0;
  const len = origData.length;
  let count = 0;
  for (let i = 0; i < len; i += 4) {
    for (let c = 0; c < 3; c++) {
      const diff = origData[i + c] - modData[i + c];
      mse += diff * diff;
      count++;
    }
  }
  mse /= count;
  if (mse === 0) return Infinity;
  return 10 * Math.log10((255 * 255) / mse);
}

/**
 * Embed a payload string into an ImageData buffer in-place (returns a new ImageData + stats).
 * @param {ImageData} sourceImageData
 * @param {string} payloadStr
 * @param {object} [opts]
 * @param {number} [opts.strength=18]
 * @returns {{ imageData: ImageData, psnr: number, repetitions: number, totalBlocks: number }}
 */
export function embedWatermark(sourceImageData, payloadStr, opts = {}) {
  const strength = opts.strength ?? DEFAULT_STRENGTH;
  const { width, height, data } = sourceImageData;
  const cols = Math.floor(width / 8);
  const rows = Math.floor(height / 8);
  const totalBlocks = cols * rows;

  const bits = buildPacket(payloadStr);
  if (totalBlocks < bits.length) {
    throw new Error(
      `Image resolution (${width}x${height}) is too small to hold the watermark.`
    );
  }

  const outData = new Uint8ClampedArray(data);
  const yBlock = new Float64Array(64);
  const cbBlock = new Float64Array(64);
  const crBlock = new Float64Array(64);
  const dctBlock = new Float64Array(64);
  const idctBlock = new Float64Array(64);
  const tmp = new Float64Array(64);

  const idx1 = U1 * 8 + V1;
  const idx2 = U2 * 8 + V2;

  let blockIndex = 0;
  for (let br = 0; br < rows; br++) {
    for (let bc = 0; bc < cols; bc++) {
      const bit = bits[blockIndex % bits.length];
      blockIndex++;

      // Extract 8x8 RGB -> YCbCr
      for (let x = 0; x < 8; x++) {
        const py = br * 8 + x;
        for (let y = 0; y < 8; y++) {
          const px = bc * 8 + y;
          const pIdx = (py * width + px) * 4;
          const r = outData[pIdx];
          const g = outData[pIdx + 1];
          const b = outData[pIdx + 2];

          const k = x * 8 + y;
          yBlock[k] = 0.299 * r + 0.587 * g + 0.114 * b;
          cbBlock[k] = -0.168736 * r - 0.331264 * g + 0.5 * b + 128;
          crBlock[k] = 0.5 * r - 0.418688 * g - 0.081312 * b + 128;
        }
      }

      dct8x8(yBlock, dctBlock, tmp);

      const c1 = dctBlock[idx1];
      const c2 = dctBlock[idx2];
      const diff = c1 - c2;

      if (bit === 1) {
        if (diff < strength) {
          const adj = (strength - diff) / 2;
          dctBlock[idx1] = c1 + adj;
          dctBlock[idx2] = c2 - adj;
        }
      } else {
        if (diff > -strength) {
          const adj = (diff + strength) / 2;
          dctBlock[idx1] = c1 - adj;
          dctBlock[idx2] = c2 + adj;
        }
      }

      idct8x8(dctBlock, idctBlock, tmp);

      // Reconstruct RGB
      for (let x = 0; x < 8; x++) {
        const py = br * 8 + x;
        for (let y = 0; y < 8; y++) {
          const px = bc * 8 + y;
          const pIdx = (py * width + px) * 4;
          const k = x * 8 + y;

          const Y = idctBlock[k];
          const Cb = cbBlock[k] - 128;
          const Cr = crBlock[k] - 128;

          outData[pIdx] = Y + 1.402 * Cr;
          outData[pIdx + 1] = Y - 0.344136 * Cb - 0.714136 * Cr;
          outData[pIdx + 2] = Y + 1.772 * Cb;
        }
      }
    }
  }

  const resultImageData = new ImageData(outData, width, height);
  const psnr = computePsnr(data, outData);
  const repetitions = Math.floor(totalBlocks / bits.length);

  return {
    imageData: resultImageData,
    psnr,
    repetitions,
    totalBlocks,
  };
}

function readByteAt(bits, bitOffset) {
  let val = 0;
  for (let b = 0; b < 8; b++) {
    val = (val << 1) | bits[bitOffset + b];
  }
  return val;
}

function tryVerifyPacket(packetBytes) {
  if (packetBytes.length < 7) return null;
  if (
    packetBytes[0] !== MAGIC_0 ||
    packetBytes[1] !== MAGIC_1 ||
    packetBytes[2] !== VERSION
  ) {
    return null;
  }
  const len = packetBytes[3];
  if (packetBytes.length !== 6 + len) return null;

  const expectedCrc = (packetBytes[4 + len] << 8) | packetBytes[5 + len];
  const actualCrc = crc16Ccitt(packetBytes.subarray(0, 4 + len));
  if (expectedCrc !== actualCrc) return null;

  const payloadBytes = packetBytes.subarray(4, 4 + len);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(payloadBytes);
  } catch {
    return null;
  }
}

function trySoftVoteAt(softDiffs, totalBlocks, phase, len) {
  const packetByteLen = 6 + len;
  const packetBitLen = packetByteLen * 8;
  if (totalBlocks < packetBitLen) return null;

  const scores = new Float64Array(packetBitLen);
  for (let idx = phase; idx < totalBlocks; idx++) {
    scores[(idx - phase) % packetBitLen] += softDiffs[idx];
  }

  const votedBits = new Uint8Array(packetBitLen);
  for (let b = 0; b < packetBitLen; b++) {
    votedBits[b] = scores[b] >= 0 ? 1 : 0;
  }

  const votedPacket = new Uint8Array(packetByteLen);
  for (let b = 0; b < packetByteLen; b++) {
    votedPacket[b] = readByteAt(votedBits, b * 8);
  }

  const decoded = tryVerifyPacket(votedPacket);
  if (decoded === null) return null;

  return {
    found: true,
    payload: decoded,
    confidence: 1,
    totalBlocks,
  };
}

function popcount(n) {
  let c = 0;
  let x = n >>> 0;
  while (x) {
    x &= x - 1;
    c++;
  }
  return c;
}

/**
 * Extract embedded payload from an ImageData buffer.
 * @param {ImageData} imageData
 * @returns {{ found: boolean, payload?: string, confidence?: number, totalBlocks: number }}
 */
export function extractWatermark(imageData) {
  const { width, height, data } = imageData;
  const cols = Math.floor(width / 8);
  const rows = Math.floor(height / 8);
  const totalBlocks = cols * rows;

  if (totalBlocks < 64) {
    return { found: false, totalBlocks };
  }

  const rawBits = new Uint8Array(totalBlocks);
  const softDiffs = new Float64Array(totalBlocks);

  const yBlock = new Float64Array(64);
  const dctBlock = new Float64Array(64);
  const tmp = new Float64Array(64);

  const idx1 = U1 * 8 + V1;
  const idx2 = U2 * 8 + V2;

  let blockIndex = 0;
  for (let br = 0; br < rows; br++) {
    for (let bc = 0; bc < cols; bc++) {
      for (let x = 0; x < 8; x++) {
        const py = br * 8 + x;
        for (let y = 0; y < 8; y++) {
          const px = bc * 8 + y;
          const pIdx = (py * width + px) * 4;
          const r = data[pIdx];
          const g = data[pIdx + 1];
          const b = data[pIdx + 2];
          yBlock[x * 8 + y] = 0.299 * r + 0.587 * g + 0.114 * b;
        }
      }

      dct8x8(yBlock, dctBlock, tmp);
      const diff = dctBlock[idx1] - dctBlock[idx2];
      rawBits[blockIndex] = diff >= 0 ? 1 : 0;
      softDiffs[blockIndex] = diff;
      blockIndex++;
    }
  }

  // Pass 1 & 2: Scan for 24-bit sync prefix (exact, then up to 3 bit errors)
  const syncTarget = (MAGIC_0 << 16) | (MAGIC_1 << 8) | VERSION;
  for (const maxErr of [0, 3]) {
    let windowVal = 0;
    for (let i = 0; i < totalBlocks - 32; i++) {
      windowVal = ((windowVal << 1) | rawBits[i]) & 0xffffff;
      if (i < 23) continue;

      if (popcount(windowVal ^ syncTarget) <= maxErr) {
        const startBit = i - 23;
        if (startBit + 32 > totalBlocks) continue;

        const len = readByteAt(rawBits, startBit + 24);
        if (len === 0 || len > 255) continue;

        const packetByteLen = 6 + len;
        const packetBitLen = packetByteLen * 8;

        if (maxErr === 0 && startBit + packetBitLen <= totalBlocks) {
          const singlePacket = new Uint8Array(packetByteLen);
          for (let b = 0; b < packetByteLen; b++) {
            singlePacket[b] = readByteAt(rawBits, startBit + b * 8);
          }
          const decoded = tryVerifyPacket(singlePacket);
          if (decoded !== null) {
            return { found: true, payload: decoded, confidence: 1, totalBlocks };
          }
        }

        const voted = trySoftVoteAt(softDiffs, totalBlocks, startBit % packetBitLen, len);
        if (voted) return voted;
      }
    }
  }

  // Pass 3: Canonical phase-0 length sweep with soft-decision majority voting
  const maxLen = Math.min(200, Math.floor(totalBlocks / 8) - 6);
  for (let len = 16; len <= maxLen; len++) {
    const voted = trySoftVoteAt(softDiffs, totalBlocks, 0, len);
    if (voted) return voted;
  }

  return { found: false, totalBlocks };
}

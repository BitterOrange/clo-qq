// A small JPEG reader and writer for one job: a phone photo too large for the model provider becomes a smaller JPEG
// (imageShrink.js). Pure JavaScript, no I/O. It reads 8-bit baseline and extended sequential Huffman files with one
// (grey) or three (YCbCr) components; anything else is refused, not guessed at.
// Each 8x8 block is turned straight into n x n pixels (n from 1 to 8), so the full-size picture is never held.
// Every byte is hostile input: each length is checked before use, the work is bounded by the size in the header, and
// whatever does not add up throws JpegError. Data that ends early is an error too: half a photo must not pass as one.

export class JpegError extends Error {}
const fail = (what) => {
  throw new JpegError(what);
};

export const MAX_PIXELS = 120000000;
// The provider scales a picture to about 2576 px on the long side by itself, so up to here nothing is lost.
export const TARGET_SIDE = 3200;
// Past this shape it is a long screenshot, whose text would be too small to read once the length fits.
export const MAX_ASPECT = 3;

const u16 = (b, i) => (b[i] << 8) | b[i + 1];
// Coefficient order in the file -> row * 8 + column.
const ZIGZAG = new Uint8Array([
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
]);

/** Where the first frame header (SOF marker) of a JPEG starts, or -1 when these bytes do not reach one. */
export function frameHeaderAt(b) {
  let i = 2;
  while (i + 3 < b.length) {
    if (b[i] !== 0xff) return -1;
    const m = b[i + 1];
    if (m === 0xff) {
      i += 1;
      continue;
    }
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd8)) {
      i += 2;
      continue;
    }
    if (m === 0xd9 || m === 0xda) return -1;
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return i;
    const len = u16(b, i + 2);
    if (len < 2) return -1;
    i += 2 + len;
  }
  return -1;
}

// { width, height, comps: [{ id, h, v, tq }] } from the frame header at i. Throws for a kind this file does not read.
function readFrame(b, i) {
  const m = b[i + 1];
  if (m !== 0xc0 && m !== 0xc1) fail('not sequential Huffman');
  if (i + 10 > b.length) fail('frame header cut off');
  const count = b[i + 9];
  if (u16(b, i + 2) !== 8 + 3 * count || i + 10 + 3 * count > b.length) fail('frame header length');
  if (b[i + 4] !== 8) fail('not 8-bit');
  const height = u16(b, i + 5);
  const width = u16(b, i + 7);
  if (width < 1 || height < 1 || width * height > MAX_PIXELS) fail('picture size');
  if (count !== 1 && count !== 3) fail('component count');
  const comps = [];
  for (let c = 0; c < count; c += 1) {
    const at = i + 10 + 3 * c;
    const comp = { id: b[at], h: b[at + 1] >> 4, v: b[at + 1] & 15, tq: b[at + 2] };
    if (![1, 2, 4].includes(comp.h) || ![1, 2, 4].includes(comp.v) || comp.tq > 3) fail('sampling or table number');
    if (comps.some((o) => o.id === comp.id)) fail('component twice');
    comps.push(comp);
  }
  // Colour is never finer than brightness in a real photo. With 1, 2 and 4 only, no finer means it divides evenly.
  if (comps.some((o) => o.h > comps[0].h || o.v > comps[0].v)) fail('sampling');
  // One component is always stored block by block, whatever its factors say.
  if (count === 1) Object.assign(comps[0], { h: 1, v: 1 });
  return { width, height, comps };
}

/** Pixels per 8x8 block, 1 to 8: the largest whose long side fits TARGET_SIDE. 0 for a shape that is not shrunk. */
export function scaleFor(width, height) {
  const long = Math.max(width, height);
  if (long > MAX_ASPECT * Math.min(width, height)) return 0;
  return Math.max(0, Math.min(8, Math.floor((TARGET_SIDE * 8) / long)));
}

/** true when these first bytes are of a JPEG this file can shrink, false when not, null when they end too early to tell. */
export function canShrink(b) {
  if (b.length < 3) return null;
  if (b[0] !== 0xff || b[1] !== 0xd8 || b[2] !== 0xff) return false;
  const at = frameHeaderAt(b);
  if (at === -1 || at + 10 > b.length || at + 2 + u16(b, at + 2) > b.length) return null;
  try {
    const f = readFrame(b, at);
    return scaleFor(f.width, f.height) > 0;
  } catch {
    return false;
  }
}

// The Orientation tag (1 to 8) of an Exif segment at [i, end), or null. Anything odd in it counts as no tag.
function exifOrientation(b, i, end) {
  if (end - i < 14 || b[i] !== 0x45 || b[i + 1] !== 0x78 || b[i + 2] !== 0x69 || b[i + 3] !== 0x66 || b[i + 4] !== 0) return null;
  const t = i + 6;
  const little = b[t] === 0x49 && b[t + 1] === 0x49;
  if (!little && !(b[t] === 0x4d && b[t + 1] === 0x4d)) return null;
  const r16 = (p) => (little ? b[p] | (b[p + 1] << 8) : u16(b, p));
  const r32 = (p) => (little ? r16(p) + r16(p + 2) * 65536 : r16(p) * 65536 + r16(p + 2));
  if (r16(t + 2) !== 42) return null;
  const dir = t + r32(t + 4);
  if (dir + 2 > end) return null;
  const count = r16(dir);
  for (let k = 0, p = dir + 2; k < count && p + 12 <= end; k += 1, p += 12) {
    if (r16(p) !== 0x0112) continue;
    const v = r16(p + 8);
    return r16(p + 2) === 3 && v >= 1 && v <= 8 ? v : null;
  }
  return null;
}

// Codes of up to FAST bits are found in one step; longer ones, rare in a photo, by the per-length limits.
const FAST = 10;
function huffmanTable({ counts, symbols }) {
  const fast = new Uint16Array(1 << FAST);
  const limit = new Int32Array(18).fill(-1);
  const first = new Int32Array(17);
  let code = 0;
  let k = 0;
  for (let len = 1; len <= 16; len += 1) {
    first[len] = k - code;
    for (let n = 0; n < counts[len - 1]; n += 1, code += 1, k += 1) {
      if (code >= 1 << len) fail('Huffman codes do not fit');
      if (len <= FAST) fast.fill((len << 8) | symbols[k], code << (FAST - len), (code + 1) << (FAST - len));
    }
    limit[len] = counts[len - 1] > 0 ? code - 1 : -1;
    code <<= 1;
  }
  return { fast, limit, first, symbols };
}

// basis[x * n + u]: the value of the u-th cosine at the x-th of n points, scaled so that n points of an 8-point
// transform keep the brightness.
function basisOf(n) {
  const m = new Float32Array(n * n);
  for (let x = 0; x < n; x += 1) {
    for (let u = 0; u < n; u += 1) m[x * n + u] = (u === 0 ? Math.SQRT1_2 : 1) * 0.5 * Math.cos(((2 * x + 1) * u * Math.PI) / (2 * n));
  }
  return m;
}

// One scan: Huffman data from pos on, for the components in it. Fills their planes; returns where the data ended.
function readScan(b, start, scan, frame, restartEvery, n) {
  let pos = start;
  // The next `have` bits of the data, low end of bits. Past a marker or the end zeros are handed out, counted in made.
  let bits = 0;
  let have = 0;
  let made = 0;

  const fill = () => {
    while (have <= 24) {
      let v = 0;
      if (pos < b.length && (b[pos] !== 0xff || b[pos + 1] === 0)) {
        v = b[pos];
        pos += v === 0xff ? 2 : 1;
      } else {
        made += 8;
      }
      bits = (bits << 8) | v;
      have += 8;
    }
  };
  const symbol = (t) => {
    if (have < 16) fill();
    const e = t.fast[(bits >>> (have - FAST)) & ((1 << FAST) - 1)];
    if (e !== 0) {
      have -= e >> 8;
      return e & 255;
    }
    for (let len = FAST + 1; len <= 16; len += 1) {
      const code = (bits >>> (have - len)) & ((1 << len) - 1);
      if (code <= t.limit[len]) {
        have -= len;
        return t.symbols[code + t.first[len]];
      }
    }
    return fail('bad Huffman code');
  };
  const value = (size) => {
    if (have < size) fill();
    have -= size;
    const v = (bits >>> have) & ((1 << size) - 1);
    return v < 1 << (size - 1) ? v - (1 << size) + 1 : v;
  };

  // Where the k-th coefficient of the file goes in the n x n corner that is kept, or -1.
  const place = new Int8Array(64);
  for (let k = 0; k < 64; k += 1) place[k] = (ZIGZAG[k] & 7) < n && ZIGZAG[k] >> 3 < n ? (ZIGZAG[k] >> 3) * n + (ZIGZAG[k] & 7) : -1;
  const basis = basisOf(n);
  const coef = new Float32Array(n * n);
  const mid = new Float32Array(n * n);
  const block = (comp, bx, by) => {
    const { dc, ac, q, plane, stride } = comp;
    const s = symbol(dc);
    if (s > 11) fail('bad size');
    if (s > 0) comp.pred += value(s);
    // Real files stay within 2047; far past it only a made-up file goes.
    if (comp.pred > 65535 || comp.pred < -65535) fail('brightness out of range');
    let flat = true;
    for (let k = 1; k < 64; k += 1) {
      const rs = symbol(ac);
      const size = rs & 15;
      if (size === 0) {
        if (rs !== 0xf0) break;
        k += 15;
        continue;
      }
      k += rs >> 4;
      if (k > 63) fail('coefficient out of the block');
      const v = value(size);
      if (place[k] !== -1) {
        coef[place[k]] = v * q[k];
        flat = false;
      }
    }
    let at = by * n * stride + bx * n;
    const base = (comp.pred * q[0]) / 8 + 128;
    if (flat) {
      for (let y = 0; y < n; y += 1, at += stride) plane.fill(base, at, at + n);
      return;
    }
    // Columns, then rows. The first coefficient is left out and added at the end as base.
    for (let v = 0; v < n; v += 1) {
      for (let x = 0; x < n; x += 1) {
        let sum = 0;
        for (let u = 0; u < n; u += 1) sum += basis[x * n + u] * coef[v * n + u];
        mid[v * n + x] = sum;
      }
    }
    for (let y = 0; y < n; y += 1, at += stride) {
      for (let x = 0; x < n; x += 1) {
        let sum = base;
        for (let v = 0; v < n; v += 1) sum += basis[y * n + v] * mid[v * n + x];
        plane[at + x] = sum;
      }
    }
    coef.fill(0);
  };

  const alone = scan.length === 1;
  const [{ h: hMax, v: vMax }] = frame.comps;
  // A component by itself is stored without the filling blocks that several together need.
  const across = alone ? Math.ceil((frame.width * scan[0].h) / (8 * hMax)) : frame.mcusAcross;
  const down = alone ? Math.ceil((frame.height * scan[0].v) / (8 * vMax)) : frame.mcusDown;
  let left = restartEvery;
  let next = 0;
  for (let my = 0; my < down; my += 1) {
    for (let mx = 0; mx < across; mx += 1) {
      if (restartEvery > 0 && left === 0) {
        if (have - made >= 8 || made > have) fail('data between restarts');
        while (b[pos] === 0xff && b[pos + 1] === 0xff) pos += 1;
        if (b[pos] !== 0xff || b[pos + 1] !== 0xd0 + next) fail('restart marker missing');
        pos += 2;
        bits = 0;
        have = 0;
        made = 0;
        next = (next + 1) & 7;
        left = restartEvery;
        for (const c of scan) c.pred = 0;
      }
      left -= 1;
      if (alone) {
        block(scan[0], mx, my);
        continue;
      }
      for (const c of scan) {
        for (let y = 0; y < c.v; y += 1) for (let x = 0; x < c.h; x += 1) block(c, mx * c.h + x, my * c.v + y);
      }
    }
    // Checked once a row, so a cut-off file with a large size in its header ends here and not after the last row.
    if (made > have) fail('data cut off');
  }
  return pos;
}

/**
 * The picture at n/8 of its size (scaleFor, unless given), not turned yet: { width, height, orientation, planes },
 * planes [Y] or [Y, Cb, Cr] with the colour ones at half the width and height. Width and height are made even, so that
 * the colours stay in place when the picture is turned. Throws JpegError for what it cannot read.
 */
export function decodeJpeg(b, { scale = null } = {}) {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) fail('not a JPEG');
  const quant = [null, null, null, null];
  const huffman = { dc: [null, null, null, null], ac: [null, null, null, null] };
  let frame = null;
  let n = 0;
  let orientation = null;
  let restartEvery = 0;
  let jfif = false;
  let adobe = null;
  let unread = 0;
  let i = 2;
  do {
    while (b[i] === 0xff && b[i + 1] === 0xff) i += 1;
    if (i + 4 > b.length || b[i] !== 0xff) fail('marker missing');
    const m = b[i + 1];
    const body = i + 4;
    const end = i + 2 + u16(b, i + 2);
    if (m < 0xc0 || (m >= 0xd0 && m <= 0xd9) || end < body || end > b.length) fail('bad segment');
    if (m === 0xda) {
      if (!frame) fail('scan before the frame');
      const count = b[body];
      if (end !== body + 4 + 2 * count || count < 1 || count > frame.comps.length) fail('scan header');
      if (b[end - 3] !== 0 || b[end - 2] !== 63 || b[end - 1] !== 0) fail('not one full scan');
      const scan = [];
      for (let c = 0; c < count; c += 1) {
        const comp = frame.comps.find((o) => o.id === b[body + 1 + 2 * c]);
        if (!comp || comp.plane) fail('component missing or read twice');
        const [td, ta] = [b[body + 2 + 2 * c] >> 4, b[body + 2 + 2 * c] & 15];
        const [dc, ac, q] = [huffman.dc[td], huffman.ac[ta], quant[comp.tq]];
        if (!dc || !ac || !q) fail('table missing');
        comp.stride = frame.mcusAcross * comp.h * n;
        Object.assign(comp, { dc: huffmanTable(dc), ac: huffmanTable(ac), q, pred: 0, plane: new Uint8ClampedArray(comp.stride * frame.mcusDown * comp.v * n) });
        scan.push(comp);
      }
      i = readScan(b, end, scan, frame, restartEvery, n);
      unread -= count;
      // On to the next marker, for a file that stores its components one after the other.
      while (unread > 0 && i < b.length && !(b[i] === 0xff && b[i + 1] >= 0xc0 && !(b[i + 1] >= 0xd0 && b[i + 1] <= 0xd7))) i += 1;
      continue;
    }
    if (m === 0xdb) {
      for (let p = body; p < end;) {
        const wide = b[p] >> 4;
        if (wide > 1 || (b[p] & 15) > 3 || p + 1 + 64 * (1 + wide) > end) fail('quantisation table');
        const t = new Uint16Array(64);
        for (let k = 0; k < 64; k += 1) t[k] = wide ? u16(b, p + 1 + 2 * k) : b[p + 1 + k];
        quant[b[p] & 15] = t;
        p += 1 + 64 * (1 + wide);
      }
    } else if (m === 0xc4) {
      for (let p = body; p < end;) {
        if (b[p] >> 4 > 1 || (b[p] & 15) > 3 || p + 17 > end) fail('Huffman table');
        const counts = b.subarray(p + 1, p + 17);
        const total = counts.reduce((a, c) => a + c, 0);
        if (total > 256 || p + 17 + total > end) fail('Huffman table length');
        // Kept as it stands: only a table that a scan uses is built.
        huffman[b[p] >> 4 ? 'ac' : 'dc'][b[p] & 15] = { counts, symbols: b.subarray(p + 17, p + 17 + total) };
        p += 17 + total;
      }
    } else if (m === 0xdd) {
      if (end !== body + 2) fail('restart interval');
      restartEvery = u16(b, body);
    } else if (m >= 0xc0 && m <= 0xcf) {
      if (frame) fail('second frame');
      frame = readFrame(b, i);
      n = scale ?? scaleFor(frame.width, frame.height);
      if (n === 0) fail('shape');
      frame.mcusAcross = Math.ceil(frame.width / (8 * frame.comps[0].h));
      frame.mcusDown = Math.ceil(frame.height / (8 * frame.comps[0].v));
      unread = frame.comps.length;
    } else if (m === 0xe0 && b[body] === 0x4a && b[body + 1] === 0x46) {
      jfif = true;
    } else if (m === 0xe1 && orientation === null) {
      orientation = exifOrientation(b, body, end);
    } else if (m === 0xee && end - body >= 12 && b[body] === 0x41 && b[body + 1] === 0x64 && b[body + 2] === 0x6f) {
      adobe = b[body + 11];
    }
    i = end;
  } while (unread > 0 || !frame);

  // Three components are YCbCr unless the file says RGB, by the rule every reader uses.
  const ids = frame.comps.map((c) => c.id).join();
  if (frame.comps.length === 3 && !jfif && (adobe === null ? ids === '82,71,66' : adobe === 0)) fail('RGB');
  const width = Math.floor((frame.width * n) / 8) & ~1;
  const height = Math.floor((frame.height * n) / 8) & ~1;
  if (width < 2 || height < 2) fail('too small');
  const [y] = frame.comps;
  return {
    width, height, orientation: orientation ?? 1,
    planes: frame.comps.map((c, k) => (k === 0 ? resample(c, width, height, 1, 1) : resample(c, width / 2, height / 2, 2 / (y.h / c.h), 2 / (y.v / c.v)))),
  };
}

// A component as a w x h plane, each new pixel the mean of dx x dy old ones (0.5: one old pixel serves two).
function resample({ plane, stride }, w, h, dx, dy) {
  const out = new Uint8Array(w * h);
  const [nx, ny] = [Math.max(1, dx), Math.max(1, dy)];
  for (let y = 0; y < h; y += 1) {
    const row = Math.floor(y * dy) * stride;
    if (nx * ny === 1 && dx === 1) {
      out.set(plane.subarray(row, row + w), y * w);
      continue;
    }
    for (let x = 0; x < w; x += 1) {
      const at = row + Math.floor(x * dx);
      let sum = 0;
      for (let j = 0; j < ny; j += 1) for (let i = 0; i < nx; i += 1) sum += plane[at + j * stride + i];
      out[y * w + x] = Math.round(sum / (nx * ny));
    }
  }
  return out;
}

// The plane as the viewer is meant to see it, by the Exif orientation. 5 to 8 swap width and height.
function turn(src, w, h, orientation) {
  if (orientation === 1) return src;
  const out = new Uint8Array(w * h);
  const swap = orientation >= 5;
  const [ow, oh] = swap ? [h, w] : [w, h];
  // Which way the new x and y run through the old picture.
  const backX = [2, 3, 6, 7].includes(orientation);
  const backY = [3, 4, 7, 8].includes(orientation);
  for (let y = 0; y < oh; y += 1) {
    const fy = backY ? oh - 1 - y : y;
    const step = (backX ? -1 : 1) * (swap ? w : 1);
    let at = (backX ? ow - 1 : 0) * (swap ? w : 1) + fy * (swap ? 1 : w);
    for (let x = 0; x < ow; x += 1, at += step) out[y * ow + x] = src[at];
  }
  return out;
}

// ---- writing: baseline, the tables of the standard's Annex K ----

const LUMA_Q = [
  16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62,
  18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99,
];
const CHROMA_Q = [
  17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99, 99, 47, 66, 99, 99, 99, 99, 99, 99,
  ...new Array(32).fill(99),
];
const hex = (s) => new Uint8Array(s.match(/../g).map((x) => parseInt(x, 16)));
// The 16 code counts, then the symbols, as a DHT segment has them.
const DC_LUMA = hex('00010501010101010100000000000000000102030405060708090a0b');
const DC_CHROMA = hex('00030101010101010101010000000000000102030405060708090a0b');
const AC_LUMA = hex('0002010303020403050504040000017d01020300041105122131410613516107227114328191a1082342b1c11552d1f02433627282090a161718191a25262728292a3435363738393a434445464748494a535455565758595a636465666768696a737475767778797a838485868788898a92939495969798999aa2a3a4a5a6a7a8a9aab2b3b4b5b6b7b8b9bac2c3c4c5c6c7c8c9cad2d3d4d5d6d7d8d9dae1e2e3e4e5e6e7e8e9eaf1f2f3f4f5f6f7f8f9fa');
const AC_CHROMA = hex('00020102040403040705040400010277000102031104052131061241510761711322328108144291a1b1c109233352f0156272d10a162434e125f11718191a262728292a35363738393a434445464748494a535455565758595a636465666768696a737475767778797a82838485868788898a92939495969798999aa2a3a4a5a6a7a8a9aab2b3b4b5b6b7b8b9bac2c3c4c5c6c7c8c9cad2d3d4d5d6d7d8d9dae2e3e4e5e6e7e8e9eaf2f3f4f5f6f7f8f9fa');

// symbol -> (code << 5) | length
function codesOf(table) {
  const out = new Uint32Array(256);
  let code = 0;
  let k = 16;
  for (let len = 1; len <= 16; len += 1, code <<= 1) for (let c = 0; c < table[len - 1]; c += 1, code += 1, k += 1) out[table[k]] = (code << 5) | len;
  return out;
}

// quality as every writer counts it, 50 to 100. The table in row order.
const quantOf = (base, quality) => Uint8Array.from(base, (v) => Math.max(1, Math.min(255, Math.floor((v * (200 - 2 * quality) + 50) / 100))));

/**
 * { width, height, planes } as a baseline JPEG, or null when it takes more than maxBytes. planes is [Y], or
 * [Y, Cb, Cr] with the colour ones at half size (rounded up).
 */
export function encodeJpeg({ width, height, planes }, { quality = 85, maxBytes }) {
  const colour = planes.length === 3;
  // Room past the limit for the headers and for the largest group of six blocks, so the limit is checked once a group.
  const out = new Uint8Array(maxBytes + 8192);
  let p = 0;
  const put = (...v) => {
    for (const x of v) out[p++] = x;
  };
  const segment = (m, ...v) => put(0xff, m, (v.length + 2) >> 8, (v.length + 2) & 255, ...v);
  const lumaQ = quantOf(LUMA_Q, quality);
  const chromaQ = quantOf(CHROMA_Q, quality);
  const inOrder = (q) => Array.from(ZIGZAG, (at) => q[at]);
  put(0xff, 0xd8);
  segment(0xe0, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0);
  segment(0xdb, 0, ...inOrder(lumaQ));
  if (colour) segment(0xdb, 1, ...inOrder(chromaQ));
  segment(0xc0, 8, height >> 8, height & 255, width >> 8, width & 255, planes.length, 1, colour ? 0x22 : 0x11, 0, ...(colour ? [2, 0x11, 1, 3, 0x11, 1] : []));
  segment(0xc4, 0x00, ...DC_LUMA);
  segment(0xc4, 0x10, ...AC_LUMA);
  if (colour) {
    segment(0xc4, 0x01, ...DC_CHROMA);
    segment(0xc4, 0x11, ...AC_CHROMA);
  }
  segment(0xda, planes.length, 1, 0, ...(colour ? [2, 0x11, 3, 0x11] : []), 0, 63, 0);

  let bits = 0;
  let have = 0;
  const write = (v, len) => {
    bits = (bits << len) | v;
    have += len;
    while (have >= 8) {
      have -= 8;
      const byte = (bits >>> have) & 255;
      out[p++] = byte;
      if (byte === 0xff) out[p++] = 0;
    }
  };
  const basis = basisOf(8);
  const px = new Float32Array(64);
  const mid = new Float32Array(64);
  const coef = new Int32Array(64);
  const block = (c, bx, by) => {
    const { src, w, h, q, dc, ac } = c;
    // Past the edge the last pixel is repeated.
    for (let y = 0; y < 8; y += 1) {
      const row = Math.min(h - 1, by * 8 + y) * w;
      for (let x = 0; x < 8; x += 1) px[y * 8 + x] = src[row + Math.min(w - 1, bx * 8 + x)] - 128;
    }
    for (let y = 0; y < 8; y += 1) {
      for (let u = 0; u < 8; u += 1) {
        let sum = 0;
        for (let x = 0; x < 8; x += 1) sum += basis[x * 8 + u] * px[y * 8 + x];
        mid[y * 8 + u] = sum;
      }
    }
    for (let k = 0; k < 64; k += 1) {
      const v = ZIGZAG[k] >> 3;
      const u = ZIGZAG[k] & 7;
      let sum = 0;
      for (let y = 0; y < 8; y += 1) sum += basis[y * 8 + v] * mid[y * 8 + u];
      coef[k] = Math.round(sum / q[ZIGZAG[k]]);
    }
    const number = (codes, run, v) => {
      const size = 32 - Math.clz32(Math.abs(v));
      const code = codes[(run << 4) | size];
      write(code >>> 5, code & 31);
      if (size > 0) write(v < 0 ? v + (1 << size) - 1 : v, size);
    };
    number(dc, 0, coef[0] - c.pred);
    c.pred = coef[0];
    let run = 0;
    for (let k = 1; k < 64; k += 1) {
      if (coef[k] === 0) {
        run += 1;
        continue;
      }
      for (; run > 15; run -= 16) write(ac[0xf0] >>> 5, ac[0xf0] & 31);
      number(ac, run, coef[k]);
      run = 0;
    }
    if (run > 0) write(ac[0] >>> 5, ac[0] & 31);
  };

  const luma = { src: planes[0], w: width, h: height, q: lumaQ, dc: codesOf(DC_LUMA), ac: codesOf(AC_LUMA), pred: 0 };
  const chroma = planes.slice(1).map((src) => ({ src, w: Math.ceil(width / 2), h: Math.ceil(height / 2), q: chromaQ, dc: codesOf(DC_CHROMA), ac: codesOf(AC_CHROMA), pred: 0 }));
  const per = colour ? 2 : 1;
  for (let my = 0; my < Math.ceil(height / (8 * per)); my += 1) {
    for (let mx = 0; mx < Math.ceil(width / (8 * per)); mx += 1) {
      for (let y = 0; y < per; y += 1) for (let x = 0; x < per; x += 1) block(luma, mx * per + x, my * per + y);
      for (const c of chroma) block(c, mx, my);
      if (p > maxBytes) return null;
    }
  }
  if (have > 0) write((1 << (8 - have)) - 1, 8 - have);
  put(0xff, 0xd9);
  return p > maxBytes ? null : out.slice(0, p);
}

/**
 * A smaller JPEG of the same photo: long side at most TARGET_SIDE, turned the way its Exif says, without any of the
 * file's metadata. A quality step down when it does not fit maxBytes, then null. Throws as decodeJpeg does.
 */
export function shrink(bytes, { maxBytes }) {
  const { width, height, orientation, planes } = decodeJpeg(bytes);
  const swap = orientation >= 5;
  const picture = {
    width: swap ? height : width, height: swap ? width : height,
    planes: planes.map((p, k) => (k === 0 ? turn(p, width, height, orientation) : turn(p, width / 2, height / 2, orientation))),
  };
  return encodeJpeg(picture, { quality: 85, maxBytes }) ?? encodeJpeg(picture, { quality: 60, maxBytes });
}

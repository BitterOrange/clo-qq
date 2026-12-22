// Reads the pictures of one message from QQ's media hosts (user's decision, 2026-12-22), for a turn in a group with
// images on. GET only, over https, to exact host names, with no QQ token and no Key: the address in the event carries
// what QQ needs. The bytes stay in memory for the one turn: never a file, a log line or a database row. What the log
// gets is the kind, the count, the status and the host name, and the host name only under QQ's own suffixes.
// A photo over the provider's limits is made smaller here first (imageShrink.js); anything else over them is not sent.
import { IMAGE_HOSTS, isQqMediaHost } from '../../core/images.js';
import { isLoopbackUrl } from '../../core/priceFetch.js';
import { canShrink, SHRINK_MAX_BYTES, shrinkImage } from './imageShrink.js';
import { frameHeaderAt } from './jpegCodec.js';

export const IMAGES_PER_TURN = 2;
export const IMAGE_TOTAL_MS = 10000;
// A provider takes up to 10 MB (Anthropic) or 5 MB (upstreams behind OpenRouter) of base64, a third more than the bytes.
export const IMAGE_MAX_BYTES = Object.freeze({ anthropic: 7000000, openrouter: 3500000 });
export const IMAGE_MAX_SIDE = 8000;
const USER_AGENT = 'clo-image-fetch';

/** The host name as the log may have it: itself under QQ's own suffixes, else 'other'. */
export const loggedHost = (h) => (isQqMediaHost(h) ? h : 'other');

// { url, host, ok }: the address to read, or ok false for one that is never read. QQ gives some as //host/path.
export function imageAddress(raw, { hosts = [], testMode = false } = {}) {
  const none = { url: null, host: null, ok: false };
  if (typeof raw !== 'string' || raw.length > 4096) return none;
  let u;
  try {
    u = new URL(raw.startsWith('//') ? `https:${raw}` : raw);
  } catch {
    return none;
  }
  const host = u.hostname.toLowerCase();
  if (testMode) return { url: u.href, host, ok: isLoopbackUrl(u.href) && !u.username && !u.password };
  const plain = u.protocol === 'https:' && u.port === '' && !u.username && !u.password;
  return { url: u.href, host, ok: plain && (IMAGE_HOSTS.includes(host) || (isQqMediaHost(host) && hosts.includes(host))) };
}

const u16be = (b, i) => (b[i] << 8) | b[i + 1];
const u16le = (b, i) => b[i] | (b[i + 1] << 8);
const u24le = (b, i) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);
const u32be = (b, i) => b.readUInt32BE(i);
const ascii = (b, i, s) => b.length >= i + s.length && b.toString('latin1', i, i + s.length) === s;

// The size in the first frame header of a JPEG, or null.
function jpegSize(b) {
  const i = frameHeaderAt(b);
  return i !== -1 && i + 8 < b.length ? { width: u16be(b, i + 7), height: u16be(b, i + 5) } : null;
}

function webpSize(b) {
  if (ascii(b, 12, 'VP8X') && b.length >= 30) return { width: u24le(b, 24) + 1, height: u24le(b, 27) + 1 };
  if (ascii(b, 12, 'VP8L') && b.length >= 25 && b[20] === 0x2f) {
    const v = b.readUInt32LE(21);
    return { width: (v & 0x3fff) + 1, height: ((v >>> 14) & 0x3fff) + 1 };
  }
  if (ascii(b, 12, 'VP8 ') && b.length >= 30 && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a) {
    return { width: u16le(b, 26) & 0x3fff, height: u16le(b, 28) & 0x3fff };
  }
  return null;
}

/** { mediaType, width, height } by the file's own first bytes, never by what QQ called it; null for anything else. */
export function readImageHeader(b) {
  if (!Buffer.isBuffer(b) || b.length < 12) return null;
  let mediaType = null;
  let size = null;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    mediaType = 'image/jpeg';
    size = jpegSize(b);
  } else if (b.length >= 24 && b.readUInt32BE(0) === 0x89504e47 && b.readUInt32BE(4) === 0x0d0a1a0a && ascii(b, 12, 'IHDR')) {
    mediaType = 'image/png';
    size = { width: u32be(b, 16), height: u32be(b, 20) };
  } else if (ascii(b, 0, 'GIF87a') || ascii(b, 0, 'GIF89a')) {
    mediaType = 'image/gif';
    size = { width: u16le(b, 6), height: u16le(b, 8) };
  } else if (ascii(b, 0, 'RIFF') && ascii(b, 8, 'WEBP')) {
    mediaType = 'image/webp';
    size = webpSize(b);
  }
  return mediaType && size && size.width > 0 && size.height > 0 ? { mediaType, ...size } : null;
}

// The whole body, or null when it is too much. Past maxBytes only a photo that can be shrunk is read on, up to
// SHRINK_MAX_BYTES; its first bytes tell, so anything else stops at once when its length was announced.
async function readCapped(res, maxBytes) {
  const said = Number(res.headers.get('content-length'));
  if (said > SHRINK_MAX_BYTES) {
    await res.body?.cancel?.().catch(() => {});
    return null;
  }
  const reader = res.body?.getReader?.();
  if (!reader) return Buffer.alloc(0);
  let chunks = [];
  let size = 0;
  let photo = null;
  let askAt = said > maxBytes ? 1 : maxBytes + 1;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks);
    size += value.byteLength;
    chunks.push(Buffer.from(value));
    if (photo !== true && size >= askAt) {
      chunks = [Buffer.concat(chunks)];
      photo = canShrink(chunks[0]);
      askAt = Math.min(4 * size, maxBytes + 1);
    }
    if (photo === false || size > (photo === true ? SHRINK_MAX_BYTES : maxBytes)) {
      await reader.cancel().catch(() => {});
      return null;
    }
  }
}

async function readOne(image, { fetch, hosts, testMode, maxBytes, signal, shrink }) {
  const at = imageAddress(image?.url, { hosts, testMode });
  const out = (status, reason, over = {}) => ({ from: image?.from === 'quoted' ? 'quoted' : 'own', status, reason, host: at.host, ...over });
  if (!at.ok) return out('failed', 'host');
  let res;
  let bytes;
  try {
    // A redirect may leave the listed hosts, so none is followed.
    res = await fetch(at.url, { method: 'GET', headers: { accept: 'image/*', 'user-agent': USER_AGENT }, redirect: 'manual', credentials: 'omit', signal });
    if (res.status !== 200) {
      await res.body?.cancel?.().catch(() => {});
      return out('failed', res.status >= 300 && res.status < 400 ? 'redirect' : 'http', { httpStatus: Number.isInteger(res.status) ? res.status : null });
    }
    bytes = await readCapped(res, maxBytes);
  } catch {
    return out('failed', signal.aborted ? 'timeout' : 'network');
  }
  if (bytes === null) return out('too_big', 'bytes');
  const head = readImageHeader(bytes);
  if (!head) return out('unsupported', 'format');
  const size = bytes.length;
  if (size > maxBytes || head.width > IMAGE_MAX_SIDE || head.height > IMAGE_MAX_SIDE) {
    // bytes is handed over and gone after this.
    const small = canShrink(bytes) === true ? await shrink(bytes, { maxBytes, signal }) : null;
    if (small) return out('ok', 'shrunk', { mediaType: 'image/jpeg', data: small.toString('base64'), bytes: small.length });
    return size > maxBytes ? out('too_big', 'bytes', { bytes: size }) : out('too_long', 'side', { bytes: size });
  }
  return out('ok', null, { mediaType: head.mediaType, data: bytes.toString('base64'), bytes: bytes.length });
}

/**
 * The turn's pictures: images is [{ from: 'own'|'quoted', url }], own ones first. Returns one entry per picture, in
 * order: { from, status, ... }, status one of ok, too_big, too_long, unsupported, failed, over (past the most one
 * turn reads). Only ok carries mediaType and data (base64). Never throws; an abort of signal ends every read.
 */
export async function fetchImages(images, { fetch, hosts = [], maxBytes, signal, deadlineAt = null, now = Date.now, testMode = false, log = () => {}, eventKey = null, shrink = shrinkImage }) {
  const list = Array.isArray(images) ? images : [];
  const ctl = new AbortController();
  const stop = () => ctl.abort();
  if (signal?.aborted) stop();
  signal?.addEventListener('abort', stop, { once: true });
  const ms = Math.max(0, Math.min(IMAGE_TOTAL_MS, deadlineAt === null ? IMAGE_TOTAL_MS : deadlineAt - now()));
  const timer = setTimeout(stop, ms);
  timer.unref?.();
  try {
    const read = await Promise.all(list.slice(0, IMAGES_PER_TURN).map((i) => readOne(i, { fetch, hosts, testMode, maxBytes, signal: ctl.signal, shrink })));
    for (const r of read) {
      log('image_read', { eventKey, kind: r.from, state: r.status, reason: r.reason, httpStatus: r.httpStatus ?? null, host: r.host === null ? null : loggedHost(r.host), bytes: r.bytes ?? null });
    }
    const kept = read.map((r) => ({ from: r.from, status: r.status, ...(r.status === 'ok' ? { mediaType: r.mediaType, data: r.data } : {}) }));
    return [...kept, ...list.slice(IMAGES_PER_TURN).map((i) => ({ from: i?.from === 'quoted' ? 'quoted' : 'own', status: 'over' }))];
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
}

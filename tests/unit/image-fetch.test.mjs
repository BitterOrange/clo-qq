// Reading the pictures of one message (channels/qq/imageFetch.js): which addresses, how much, what is recognised, and
// what the log gets. A stubbed fetch; no network.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import '../harness/net-guard.mjs';
import { fetchImages, IMAGE_MAX_BYTES, IMAGE_MAX_SIDE, IMAGES_PER_TURN, imageAddress, loggedHost, readImageHeader } from '../../src/clo-plugin/lib/channels/qq/imageFetch.js';
import { IMAGE_HOSTS, isQqMediaHost } from '../../src/clo-plugin/lib/core/images.js';
import { sanitizeData } from '../../src/clo-plugin/lib/core/log.js';
import { SHRINK_MAX_BYTES } from '../../src/clo-plugin/lib/channels/qq/imageShrink.js';
import { gif, jpeg, photo, png, webpL, webpLossy, webpX, withOrientation } from '../fixtures/pictures.mjs';

const URL_A = `https://${IMAGE_HOSTS[0]}/download?appid=1&fileid=FILE-ID&rkey=SECRET-RKEY`;
const own = (url = URL_A) => ({ from: 'own', url });

function reader(respond = async () => new Response(png())) {
  const calls = [];
  const logs = [];
  const fetch = async (url, init) => {
    calls.push({ url, init });
    return respond(url, init, calls.length);
  };
  const read = (images, over = {}) => fetchImages(images, { fetch, maxBytes: 1000, log: (event, data) => logs.push({ event, ...data }), eventKey: 'ek', ...over });
  return { read, calls, logs };
}

test('only https on the default port to the exact hosts; an owner host only under QQ\'s suffixes', () => {
  for (const h of IMAGE_HOSTS) assert.equal(imageAddress(`https://${h}/a`).ok, true, h);
  assert.equal(imageAddress(`//${IMAGE_HOSTS[0]}/a?b=1`).url, `https://${IMAGE_HOSTS[0]}/a?b=1`, 'an address with no scheme is https');
  for (const bad of [
    `http://${IMAGE_HOSTS[0]}/a`, `https://${IMAGE_HOSTS[0]}:8443/a`, `https://u:p@${IMAGE_HOSTS[0]}/a`, `https://${IMAGE_HOSTS[0]}.evil.example/a`,
    `https://x.${IMAGE_HOSTS[0]}/a`, `https://${IMAGE_HOSTS[0]}@evil.example/a`, 'https://127.0.0.1/a', 'https://[::1]/a', 'http://169.254.169.254/latest', 'file:///etc/passwd',
    'data:image/png;base64,AAAA', 'not an address', '', null, 5, 'https://gchat.qpic.cn/a', `https://${'a'.repeat(5000)}`,
  ]) assert.equal(imageAddress(bad).ok, false, String(bad).slice(0, 80));
  assert.equal(imageAddress('https://gchat.qpic.cn/a', { hosts: ['gchat.qpic.cn'] }).ok, true, 'positive control: the owner added it');
  assert.equal(imageAddress('https://evil.example/a', { hosts: ['evil.example'] }).ok, false, 'a host of the file is held to the suffixes here too');
  for (const h of ['qq.com', 'evilqq.com', 'a.qq.com.evil.example', '*.qq.com', 'A.QQ.COM', 'a.qq.com.', '.qq.com']) assert.equal(isQqMediaHost(h), false, h);
  assert.equal(loggedHost('evil.example'), 'other');
  assert.equal(imageAddress('http://127.0.0.1:9/a', { testMode: true }).ok, true, 'tests read from loopback only');
  assert.equal(imageAddress(URL_A, { testMode: true }).ok, false);
});

test('the request: GET, no redirect followed, no token, Key, cookie or referrer', async () => {
  const r = reader();
  const [img] = await r.read([own()]);
  assert.deepEqual([img.status, img.mediaType, Buffer.from(img.data, 'base64').equals(png())], ['ok', 'image/png', true]);
  assert.equal(r.calls.length, 1);
  const { init, url } = r.calls[0];
  assert.equal(url, URL_A);
  assert.deepEqual([init.method, init.redirect, init.credentials], ['GET', 'manual', 'omit']);
  assert.deepEqual(Object.keys(init.headers).sort(), ['accept', 'user-agent']);
});

test('recognised by its own first bytes, with its size: jpeg, png, gif, three webp', () => {
  for (const [b, type] of [[jpeg(300, 200), 'image/jpeg'], [png(300, 200), 'image/png'], [gif(300, 200), 'image/gif'], [webpX(300, 200), 'image/webp'], [webpL(300, 200), 'image/webp'], [webpLossy(300, 200), 'image/webp']]) {
    assert.deepEqual(readImageHeader(b), { mediaType: type, width: 300, height: 200 });
  }
  for (const b of [Buffer.from('<html>not a picture</html>'), Buffer.alloc(0), Buffer.from('BM0000000000000000'), png().subarray(0, 14), Buffer.from('ffd8ffe000', 'hex'), png(0, 5), Buffer.from('ffd8ff'.padEnd(40, 'f'), 'hex')]) {
    assert.equal(readImageHeader(b), null);
  }
});

test('each way a read can end has its status, and only a good one carries bytes', async () => {
  const cases = [
    [async () => new Response(png(10, 10, 1001)), 'too_big', 'bytes'],
    [async () => new Response(png(), { headers: { 'content-length': '999999' } }), 'too_big', 'bytes'],
    [async () => new Response(png(IMAGE_MAX_SIDE + 1, 10)), 'too_long', 'side'],
    [async () => new Response(jpeg(IMAGE_MAX_SIDE + 1, 6000)), 'too_long', 'side'],
    [async () => new Response(jpeg(IMAGE_MAX_SIDE + 1, 6000, { sof: 0xc0 })), 'too_long', 'side'],
    [async () => new Response('<html>expired</html>'), 'unsupported', 'format'],
    [async () => new Response('gone', { status: 404 }), 'failed', 'http'],
    [async () => new Response(null, { status: 302, headers: { location: 'https://evil.example/' } }), 'failed', 'redirect'],
    [async () => { throw new TypeError('fetch failed SECRET'); }, 'failed', 'network'],
    [async () => new Response(png(IMAGE_MAX_SIDE, 10, 1000)), 'ok', null],
  ];
  for (const [respond, status, reason] of cases) {
    const r = reader(respond);
    const [img] = await r.read([own()]);
    assert.equal(img.status, status, reason);
    assert.equal('data' in img, status === 'ok');
    assert.equal(r.logs[0].reason, reason);
    assert.equal(r.calls.length, 1, 'read once');
  }
  const none = reader();
  assert.deepEqual(await none.read([own('https://evil.example/x')]), [{ from: 'own', status: 'failed' }]);
  assert.equal(none.calls.length, 0, 'an address off the list is never asked');
  assert.equal(none.logs[0].host, 'other');
});

test('at most two are read, in order; the rest are said to be unread', async () => {
  const r = reader();
  const out = await r.read([own(), { from: 'quoted', url: URL_A }, own(), own()]);
  assert.deepEqual(out.map((i) => [i.from, i.status]), [['own', 'ok'], ['quoted', 'ok'], ['own', 'over'], ['own', 'over']]);
  assert.equal(r.calls.length, IMAGES_PER_TURN);
});

test('an abort, or no time left, ends every read; nothing is thrown', async () => {
  const hang = (_u, { signal }) => new Promise((_r, reject) => {
    if (signal.aborted) reject(signal.reason);
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
  const ctl = new AbortController();
  const r = reader(hang);
  const p = r.read([own(), own()], { signal: ctl.signal });
  setTimeout(() => ctl.abort(), 5);
  assert.deepEqual((await p).map((i) => i.status), ['failed', 'failed']);
  const late = reader(hang);
  assert.deepEqual((await late.read([own()], { deadlineAt: 1000, now: () => 990 })).map((i) => i.status), ['failed']);
  assert.equal(late.logs[0].reason, 'timeout');
});

test('the log has the kind, the state, the host and the size, and never the address', async () => {
  const r = reader();
  await r.read([own()]);
  const { event, ...data } = r.logs[0];
  assert.equal(event, 'image_read');
  assert.deepEqual(data, { eventKey: 'ek', kind: 'own', state: 'ok', reason: null, httpStatus: null, host: IMAGE_HOSTS[0], bytes: 64 });
  assert.equal(sanitizeData(data).dropped, 0, 'every key is on the log\'s list');
  assert.doesNotMatch(JSON.stringify(r.logs), /RKEY|FILE-ID|download/);
});

test('the byte limits stay under what the providers take as base64', () => {
  assert.ok(Math.ceil(IMAGE_MAX_BYTES.anthropic / 3) * 4 <= 10000000);
  assert.ok(Math.ceil(IMAGE_MAX_BYTES.openrouter / 3) * 4 <= 5000000);
  assert.ok(Math.ceil(IMAGE_MAX_BYTES.anthropic / 3) * 4 * IMAGES_PER_TURN < 32000000, 'and a whole request under 32 MB');
});

// ---- a photo over the limits is made smaller ----

// The worker does not keep the process alive, so the tests that wait for it do.
let alive;
let large;
let heavy;
before(() => {
  alive = setInterval(() => {}, 1000);
  large = photo(8200, 6100);
  heavy = photo(6000, 4500);
});
after(() => clearInterval(alive));

// A body in pieces, with or without its length in the headers. pulled counts the bytes asked for.
function inPieces(file, { announced, piece = 65536 }) {
  const r = { pulled: 0, cancelled: false };
  r.respond = async () => new Response(new ReadableStream({
    pull(c) {
      const part = file.subarray(r.pulled, r.pulled + piece);
      r.pulled += part.length;
      if (part.length === 0) c.close();
      else c.enqueue(Uint8Array.from(part));
    },
    cancel() { r.cancelled = true; },
  }, { highWaterMark: 0 }), announced ? { headers: { 'content-length': String(file.length) } } : {});
  return r;
}

test('a photo with a side over the limit, or too many bytes, goes out smaller, upright and marked in the log', async () => {
  // 8200 x 6100 at 3/8, 6000 x 4500 at 4/8.
  for (const [file, maxBytes, size] of [[large, 7000000, [3074, 2286]], [withOrientation(large, 6), 7000000, [2286, 3074]], [heavy, 200000, [3000, 2250]]]) {
    for (const announced of [true, false]) {
      const r = reader(inPieces(file, { announced }).respond);
      const [img] = await r.read([own()], { maxBytes });
      assert.deepEqual([img.status, img.mediaType], ['ok', 'image/jpeg']);
      const data = Buffer.from(img.data, 'base64');
      assert.ok(data.length <= maxBytes);
      assert.deepEqual(readImageHeader(data), { mediaType: 'image/jpeg', width: size[0], height: size[1] });
      const { event, ...line } = r.logs[0];
      assert.equal(event, 'image_read');
      assert.deepEqual(line, { eventKey: 'ek', kind: 'own', state: 'ok', reason: 'shrunk', httpStatus: null, host: IMAGE_HOSTS[0], bytes: data.length });
      assert.equal(sanitizeData(line).dropped, 0);
    }
  }
  // Control: a photo within the limits is sent as it came.
  const r = reader(async () => new Response(heavy));
  const [img] = await r.read([own()], { maxBytes: 7000000 });
  assert.equal(img.data, heavy.toString('base64'));
  assert.equal(r.logs[0].reason, null);
});

test('two photos of one message are both made smaller', async () => {
  const r = reader(async () => new Response(heavy));
  const out = await r.read([own(), { from: 'quoted', url: URL_A }], { maxBytes: 200000 });
  assert.deepEqual(out.map((i) => [i.from, i.status]), [['own', 'ok'], ['quoted', 'ok']]);
  assert.deepEqual(r.logs.map((l) => l.reason), ['shrunk', 'shrunk']);
});

test('what cannot be made smaller keeps the status it had', async () => {
  const broken = Buffer.from(large.subarray(0, large.length / 2));
  const long = photo(8200, 2600);
  for (const [what, file, maxBytes, status, reason] of [
    ['cut off, long side', broken, 7000000, 'too_long', 'side'],
    ['cut off, many bytes', broken, 200000, 'too_big', 'bytes'],
    ['a long screenshot', long, 7000000, 'too_long', 'side'],
  ]) {
    const r = reader(async () => new Response(file));
    assert.deepEqual(await r.read([own()], { maxBytes }), [{ from: 'own', status }], what);
    assert.deepEqual([r.logs[0].state, r.logs[0].reason, r.logs[0].bytes], [status, reason, file.length], what);
  }
  // Shrinking that gives nothing, whatever the reason, is the same.
  let asked = 0;
  const shrink = async () => {
    asked += 1;
    return null;
  };
  const r = reader(async () => new Response(large));
  assert.deepEqual(await r.read([own()], { maxBytes: 7000000, shrink }), [{ from: 'own', status: 'too_long' }]);
  assert.equal(asked, 1);
});

test('past the limit only a photo is read on, and that up to its own limit', async () => {
  const maxBytes = 1000000;
  const other = png(4000, 3000, 6000000);
  const progressive = Buffer.concat([jpeg(4000, 3000), Buffer.alloc(6000000)]);
  const endless = Buffer.concat([heavy.subarray(0, heavy.length - 2), Buffer.alloc(SHRINK_MAX_BYTES)]);
  for (const [what, file, announced, least, most] of [
    ['a png whose length is known stops at its first bytes', other, true, 1, 65536],
    ['a png of unknown length stops at the limit', other, false, maxBytes, maxBytes + 65536],
    ['a progressive photo stops at its first bytes', progressive, true, 1, 65536],
    ['a progressive photo of unknown length stops at the limit', progressive, false, maxBytes, maxBytes + 65536],
    ['a photo announced as past its own limit is not read at all', endless, true, 0, 0],
    ['a photo of unknown length stops at its own limit', endless, false, SHRINK_MAX_BYTES, SHRINK_MAX_BYTES + 65536],
  ]) {
    const body = inPieces(file, { announced });
    const r = reader(body.respond);
    assert.deepEqual(await r.read([own()], { maxBytes }), [{ from: 'own', status: 'too_big' }], what);
    assert.ok(body.pulled >= least && body.pulled <= most, `${what}: ${body.pulled}`);
    assert.ok(body.cancelled, what);
    assert.equal(r.logs[0].bytes, null, 'not read to the end, so its size is not known');
  }
  // Control: a real photo with its length known is read past the same limit, also when its header comes in bits.
  const body = inPieces(heavy, { announced: true, piece: 100 });
  const r = reader(body.respond);
  assert.equal((await r.read([own()], { maxBytes: 200000 }))[0].status, 'ok');
  assert.equal(body.pulled, heavy.length);
});

test('an abort while a photo is made smaller ends it, with the status it had', async () => {
  const ctl = new AbortController();
  let working = false;
  const shrink = (_b, { signal }) => new Promise((resolve) => {
    working = true;
    signal.addEventListener('abort', () => resolve(null), { once: true });
  });
  const r = reader(async () => new Response(large));
  const p = r.read([own()], { maxBytes: 7000000, signal: ctl.signal, shrink });
  for (let k = 0; k < 500 && !working; k += 1) await new Promise((next) => setTimeout(next, 5));
  assert.ok(working, 'control: it had started');
  ctl.abort();
  assert.deepEqual(await p, [{ from: 'own', status: 'too_long' }]);
  // The real worker under the time that is left: far too little for this photo.
  const late = reader(async () => new Response(large));
  const t = performance.now();
  const [img] = await late.read([own()], { maxBytes: 7000000, deadlineAt: 1000, now: () => 900 });
  assert.ok(['too_long', 'failed'].includes(img.status), img.status);
  assert.ok(performance.now() - t < 5000);
});

// Making a large photo smaller (channels/qq/jpegCodec.js and imageShrink.js): colours, turning, the kinds that are read
// and refused, broken input, and the worker thread: one at a time, stopped on a signal, never in the bot's way.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import '../harness/net-guard.mjs';
import { shrinkImage } from '../../src/clo-plugin/lib/channels/qq/imageShrink.js';
import { canShrink, decodeJpeg, encodeJpeg, frameHeaderAt, JpegError, MAX_PIXELS, scaleFor, shrink, TARGET_SIDE } from '../../src/clo-plugin/lib/channels/qq/jpegCodec.js';
import { jpeg, photo, pillow, PILLOW_READ, PILLOW_REFUSED, png, QUARTERS, withOrientation, yccOf } from '../fixtures/pictures.mjs';

const CHANNEL = fileURLToPath(new URL('../../src/clo-plugin/lib/channels/qq/', import.meta.url));
const MAX = 7000000;
const never = new AbortController().signal;
let dir;
let alive;
let big;
before(() => {
  dir = mkdtempSync(join(tmpdir(), 'clo-shrink-'));
  // The worker does not keep the process alive, so the tests that wait for it do.
  alive = setInterval(() => {}, 1000);
  big = photo(8200, 2800);
});
after(() => {
  clearInterval(alive);
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

// Which quarter of QUARTERS is seen top left, top right, bottom left, bottom right; every one must be a clear match.
function seen({ width, height, planes }) {
  return [[1, 1], [3, 1], [1, 3], [3, 3]].map(([qx, qy]) => {
    const at = planes.map((p, k) => {
      const [w, h] = k === 0 ? [width, height] : [width / 2, height / 2];
      return p[Math.floor((h * qy) / 4) * w + Math.floor((w * qx) / 4)];
    });
    return QUARTERS.findIndex((c) => at.every((v, k) => Math.abs(v - yccOf(c)[k]) <= 4));
  });
}
const throwsClean = (b, message, o) => assert.throws(() => decodeJpeg(b, o), (e) => e instanceof JpegError, message);

test('files written by another library come out in the right colours at every scale', () => {
  for (const name of PILLOW_READ) {
    for (let scale = 1; scale <= 8; scale += 1) {
      const p = decodeJpeg(pillow(name), { scale });
      const label = `${name} at ${scale}/8`;
      assert.deepEqual([p.width, p.height], [(72 * scale) / 8 & ~1, (56 * scale) / 8 & ~1], label);
      assert.equal(p.planes.length, name === 'grey' ? 1 : 3, label);
      assert.deepEqual(p.planes.map((q) => q.length), [p.width * p.height, ...new Array(p.planes.length - 1).fill((p.width * p.height) / 4)], label);
      assert.deepEqual(seen(p), [0, 1, 2, 3], label);
    }
  }
});

test('noise survives a round trip, so every code length, the long ones too, is read right', () => {
  let seed = 7;
  const noise = (n) => Uint8Array.from({ length: n }, () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed >> 16;
  });
  const src = { width: 120, height: 88, planes: [noise(120 * 88), noise(60 * 44), noise(60 * 44)] };
  const got = decodeJpeg(encodeJpeg(src, { quality: 100, maxBytes: MAX }));
  for (const k of [0, 1, 2]) {
    const worst = src.planes[k].reduce((m, v, i) => Math.max(m, Math.abs(v - got.planes[k][i])), 0);
    assert.ok(worst <= 5, `plane ${k}: off by ${worst}`);
  }
  // Control: the comparison notices planes that differ.
  assert.ok(src.planes[1].some((v, i) => Math.abs(v - got.planes[2][i]) > 100));
});

test('components stored one after the other, not a whole number of blocks across', () => {
  // Each as this writer stores a grey picture, put together under one frame header.
  const whole = decodeJpeg(pillow('c420'));
  const parts = whole.planes.map((p, k) => Buffer.from(encodeJpeg({ width: k ? 36 : 72, height: k ? 28 : 56, planes: [p] }, { quality: 95, maxBytes: MAX })));
  const at = frameHeaderAt(parts[0]);
  const frame = Buffer.from([0xff, 0xc1, 0, 17, 8, 0, 56, 0, 72, 3, 1, 0x22, 0, 2, 0x11, 0, 3, 0x11, 0]);
  const tables = (b) => b.subarray(frameHeaderAt(b) + 13, b.lastIndexOf(Buffer.from([0xff, 0xda])));
  const scan = (b, id) => {
    const s = b.lastIndexOf(Buffer.from([0xff, 0xda]));
    return Buffer.concat([Buffer.from([0xff, 0xda, 0, 8, 1, id, 0, 0, 63, 0]), b.subarray(s + 10, b.length - 2)]);
  };
  const file = Buffer.concat([parts[0].subarray(0, at), frame, tables(parts[0]), ...parts.map((b, k) => scan(b, k + 1)), Buffer.from([0xff, 0xd9])]);
  assert.deepEqual(seen(decodeJpeg(file)), [0, 1, 2, 3]);
  const twice = Buffer.concat([parts[0].subarray(0, at), frame, tables(parts[0]), scan(parts[0], 1), scan(parts[0], 1), scan(parts[0], 1)]);
  throwsClean(twice, 'the same component twice');
});

test('the picture is turned the way its Exif says, and the Exif is gone', () => {
  // The quarter seen at top left, top right, bottom left, bottom right for each value, by the Exif standard.
  const expected = { 1: [0, 1, 2, 3], 2: [1, 0, 3, 2], 3: [3, 2, 1, 0], 4: [2, 3, 0, 1], 5: [0, 2, 1, 3], 6: [2, 0, 3, 1], 7: [3, 1, 2, 0], 8: [1, 3, 0, 2] };
  for (const name of ['c444', 'c422', 'c420']) {
    for (const [value, want] of Object.entries(expected)) {
      for (const little of [true, false]) {
        const out = shrink(withOrientation(pillow(name), Number(value), { little }), { maxBytes: MAX });
        const p = decodeJpeg(out);
        assert.deepEqual(seen(p), want, `${name} orientation ${value}`);
        assert.deepEqual([p.width, p.height], value >= 5 ? [56, 72] : [72, 56]);
        assert.equal(Buffer.from(out).includes('Exif'), false);
      }
    }
  }
  assert.equal(withOrientation(pillow('c444'), 6).includes('Exif'), true, 'control: it was there before');
  for (const odd of [0, 9, 65535]) assert.deepEqual(seen(decodeJpeg(shrink(withOrientation(pillow('c420'), odd), { maxBytes: MAX }))), [0, 1, 2, 3], 'a value that means nothing');
});

test('the scale: the largest that fits the target side, none for a long screenshot', () => {
  for (const [w, h] of [[8160, 6144], [6144, 8160], [12000, 9000], [4000, 3000], [8001, 2667], [18000, 6600]]) {
    const n = scaleFor(w, h);
    const long = Math.max(w, h);
    assert.ok(n >= 1 && n <= 8 && (long * n) / 8 <= TARGET_SIDE, `${w}x${h}`);
    assert.ok(n === 8 || (long * (n + 1)) / 8 > TARGET_SIDE, `${w}x${h}: a larger one would not fit`);
  }
  assert.equal(scaleFor(3000, 2000), 8, 'a small picture with a large file keeps its size');
  assert.equal(scaleFor(9000, 2999), 0);
  assert.equal(scaleFor(1080, 12000), 0);
});

test('what can be shrunk is told from the first bytes; other kinds are refused, not read wrong', () => {
  for (const name of PILLOW_READ) {
    const b = pillow(name);
    const at = frameHeaderAt(b);
    assert.equal(canShrink(b), true, name);
    assert.equal(canShrink(b.subarray(0, at + 30)), true, `${name}: its first bytes are enough`);
    assert.equal(canShrink(b.subarray(0, at + 9)), null, `${name}: too early to tell`);
  }
  for (const name of ['progressive', 'cmyk']) assert.equal(canShrink(pillow(name)), false, name);
  for (const name of PILLOW_REFUSED) throwsClean(pillow(name), name);
  assert.equal(canShrink(png()), false);
  assert.equal(canShrink(Buffer.from([0xff, 0xd8])), null);
  assert.equal(canShrink(jpeg(9000, 6000, { sof: 0xc0 })), false, 'no sampling factors');
  assert.equal(canShrink(photo(3000, 900)), false, 'a long shape');
  // One byte of a good file changed at a time.
  const good = pillow('c420');
  const f = frameHeaderAt(good);
  const changed = (at, ...v) => {
    const b = Buffer.from(good);
    b.set(v, at);
    return b;
  };
  for (const [what, b] of [
    ['12-bit', changed(f + 4, 12)], ['arithmetic', changed(f + 1, 0xc9)], ['lossless', changed(f + 1, 0xc3)], ['no width', changed(f + 7, 0, 0)], ['no height', changed(f + 5, 0, 0)],
    ['too many pixels', changed(f + 5, 0xff, 0xff, 0xff, 0xff)], ['two components', changed(f + 9, 2)], ['zero sampling', changed(f + 11, 0x02)], ['sampling 3', changed(f + 11, 0x32)],
    ['colour finer than brightness', changed(f + 14, 0x44)], ['a component twice', changed(f + 13, 1)], ['table number 9', changed(f + 12, 9)], ['length', changed(f + 3, 18)],
  ]) {
    assert.equal(canShrink(b), false, what);
    throwsClean(b, what);
  }
  assert.ok(65535 * 65535 > MAX_PIXELS);
  assert.deepEqual(seen(decodeJpeg(changed(f + 1, 0xc1))), [0, 1, 2, 3], 'control: extended sequential is read');
});

test('cut off, missing tables, wrong lengths and bad codes end in a clean error', () => {
  for (const name of ['c420', 'restarts', 'grey']) {
    const good = pillow(name);
    assert.ok(decodeJpeg(good.subarray(0, good.length - 2)), 'control: only the end marker is missing');
    for (let n = 0; n < good.length - 4; n += 1) throwsClean(good.subarray(0, n), `${name} cut at ${n}`);
  }
  const good = pillow('c420');
  const segments = [];
  for (let i = 2; good[i + 1] !== 0xda; i += 2 + good.readUInt16BE(i + 2)) segments.push([i, i + 2 + good.readUInt16BE(i + 2), good[i + 1]]);
  for (const kind of [0xdb, 0xc4, 0xc0]) {
    const [from, to] = segments.find((s) => s[2] === kind);
    throwsClean(Buffer.concat([good.subarray(0, from), good.subarray(to)]), `without segment ${kind.toString(16)}`);
    for (const length of [0, 1, 2, 9, 65535]) {
      const b = Buffer.from(good);
      b.writeUInt16BE(length, from + 2);
      throwsClean(b, `segment ${kind.toString(16)} says ${length}`);
    }
  }
  const restarts = pillow('restarts');
  const rst = restarts.indexOf(Buffer.from([0xff, 0xd1]));
  assert.ok(rst > 0, 'control: it has restart markers');
  const wrong = Buffer.from(restarts);
  wrong[rst + 1] = 0xd5;
  throwsClean(wrong, 'a restart marker out of order');
  // A large size in the header and next to no data: over at the first row, not after the last.
  const huge = Buffer.from(good);
  huge.writeUInt16BE(9000, frameHeaderAt(good) + 5);
  huge.writeUInt16BE(13000, frameHeaderAt(good) + 7);
  const t = performance.now();
  throwsClean(huge, 'huge');
  assert.ok(performance.now() - t < 2000);
});

test('thousands of damaged files: a clean error or a picture, soon', () => {
  let seed = 20261222;
  const random = (n) => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return (seed >> 8) % n;
  };
  const files = PILLOW_READ.map((name) => withOrientation(pillow(name), 6));
  let read = 0;
  let refused = 0;
  let slowest = 0;
  for (let k = 0; k < 6000; k += 1) {
    const b = Buffer.from(files[k % files.length]);
    for (let m = random(4); m >= 0; m -= 1) b[random(b.length)] = random(3) === 0 ? 0xff : random(256);
    const input = random(5) === 0 ? Buffer.concat([b.subarray(0, random(b.length)), b.subarray(random(b.length))]) : b;
    const t = performance.now();
    try {
      canShrink(input);
      const out = shrink(input, { maxBytes: MAX });
      assert.ok(out === null || out.length <= MAX);
      read += 1;
    } catch (e) {
      assert.ok(e instanceof JpegError, `case ${k}: ${e?.stack}`);
      refused += 1;
    }
    slowest = Math.max(slowest, performance.now() - t);
  }
  assert.ok(read > 500 && refused > 500, `both kinds happened: ${read} read, ${refused} refused`);
  assert.ok(slowest < 5000, `the slowest took ${Math.round(slowest)} ms`);
});

test('the result fits the limit it is given, by lower quality first, else none', () => {
  let seed = 3;
  const noise = (n) => Uint8Array.from({ length: n }, () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed >> 16;
  });
  const file = encodeJpeg({ width: 640, height: 480, planes: [noise(640 * 480), noise(320 * 240), noise(320 * 240)] }, { quality: 100, maxBytes: MAX });
  const best = shrink(file, { maxBytes: MAX }).length;
  const lower = shrink(file, { maxBytes: best - 1 });
  assert.ok(lower.length < best * 0.8, `${lower.length} of ${best}`);
  assert.deepEqual([decodeJpeg(lower).width, decodeJpeg(lower).height], [640, 480]);
  assert.equal(shrink(file, { maxBytes: lower.length }).length, lower.length, 'exactly the limit is in it');
  assert.equal(shrink(file, { maxBytes: lower.length - 1 }), null);
});

// ---- the worker ----

// Workers that misbehave. The bytes they are given are the path of a file to write to.
const fake = (name, code) => {
  const file = join(dir, `${name}.mjs`);
  writeFileSync(file, `import { appendFileSync } from 'node:fs';\nimport { parentPort, workerData } from 'node:worker_threads';\nconst path = Buffer.from(workerData.bytes).toString();\n${code}\n`);
  return pathToFileURL(file);
};
const given = (name) => Buffer.from(join(dir, name));

test('in a worker: a photo over 8000 px becomes one that fits, and the event loop goes on meanwhile', async () => {
  const lagOf = async (work) => {
    let lag = 0;
    let at = performance.now();
    const tick = setInterval(() => {
      lag = Math.max(lag, performance.now() - at);
      at = performance.now();
    }, 2);
    const start = performance.now();
    const out = await work();
    const took = performance.now() - start;
    await new Promise((r) => setTimeout(r, 10));
    clearInterval(tick);
    return { out, took, lag };
  };
  const r = await lagOf(() => shrinkImage(Buffer.from(big), { maxBytes: MAX, signal: never }));
  assert.ok(Buffer.isBuffer(r.out));
  const p = decodeJpeg(r.out);
  assert.deepEqual([p.width, p.height, seen(p)], [3074, 1050, [0, 1, 2, 3]]);
  // Control: the same work on this thread blocks it for as long as it takes.
  const here = await lagOf(async () => shrink(big, { maxBytes: MAX }));
  assert.ok(here.lag >= here.took * 0.9, `${here.lag} of ${here.took}`);
  assert.ok(r.lag < here.took / 2, `blocked for ${Math.round(r.lag)} ms; the work takes ${Math.round(here.took)}`);
});

test('two at once: both come out, and the second starts when the first is gone', async () => {
  const both = await Promise.all([Buffer.from(big), pillow('c420')].map((b) => shrinkImage(b, { maxBytes: MAX, signal: never })));
  assert.deepEqual(both.map((b) => decodeJpeg(b).width), [3074, 72]);
  const worker = fake('turns', "appendFileSync(path, 'start ');\nawait new Promise((r) => setTimeout(r, 60));\nappendFileSync(path, 'end ');\nparentPort.postMessage(new Uint8Array(1));");
  await Promise.all([1, 2, 3].map(() => shrinkImage(given('order'), { maxBytes: MAX, signal: never, worker })));
  assert.equal(readFileSync(join(dir, 'order'), 'utf8'), 'start end '.repeat(3));
});

test('a worker that fails in any way gives null, and the next picture is fine', async () => {
  const cases = {
    throws: 'throw new Error(path);',
    exits: 'process.exit(3);',
    'other-answer': "parentPort.postMessage('done');",
    'too-large': 'parentPort.postMessage(new Uint8Array(workerData.maxBytes + 1));',
    'heap-full': 'const all = [];\nfor (;;) all.push({ a: all.length, b: [all.length] });',
    'not-code': 'this is not code',
  };
  for (const [name, code] of Object.entries(cases)) {
    assert.equal(await shrinkImage(given('unused'), { maxBytes: 1000, signal: never, worker: fake(name, code) }), null, name);
  }
  assert.equal(await shrinkImage(given('unused'), { maxBytes: 1000, signal: never, worker: pathToFileURL(join(dir, 'missing.mjs')) }), null);
  assert.equal(await shrinkImage(pillow('progressive'), { maxBytes: MAX, signal: never }), null, 'a kind that is not read');
  assert.equal(await shrinkImage(pillow('c420').subarray(0, 500), { maxBytes: MAX, signal: never }), null, 'cut off');
  assert.ok(await shrinkImage(pillow('c420'), { maxBytes: MAX, signal: never }), 'control: the next one');
});

test('the worker gets no environment', async () => {
  const worker = fake('env', 'parentPort.postMessage(new Uint8Array(Object.keys(process.env).length));');
  assert.equal((await shrinkImage(given('unused'), { maxBytes: 100000, signal: never, worker })).length, 0);
  assert.ok(Object.keys(process.env).length > 0, 'control: this process has one');
});

test('a signal ends the work at once, running or waiting, and frees the place', async () => {
  const worker = fake('hangs', "appendFileSync(path, 'start ');\nfor (;;);");
  const ctl = new AbortController();
  const running = shrinkImage(given('hang-1'), { maxBytes: MAX, signal: ctl.signal, worker });
  const waitingCtl = new AbortController();
  const waiting = shrinkImage(given('hang-2'), { maxBytes: MAX, signal: waitingCtl.signal, worker });
  const next = shrinkImage(pillow('c420'), { maxBytes: MAX, signal: never });
  const started = () => {
    try {
      return readFileSync(join(dir, 'hang-1'), 'utf8') === 'start ';
    } catch {
      return false;
    }
  };
  for (let k = 0; k < 500 && !started(); k += 1) await new Promise((r) => setTimeout(r, 10));
  assert.ok(started(), 'control: it was running');
  waitingCtl.abort();
  assert.equal(await waiting, null, 'the waiting one does not wait for the first');
  let t = performance.now();
  ctl.abort();
  assert.equal(await running, null);
  assert.ok(performance.now() - t < 1000);
  assert.ok(await next, 'the place is free again');
  assert.throws(() => readFileSync(join(dir, 'hang-2')), /ENOENT/, 'the waiting one never started');
  t = performance.now();
  assert.equal(await shrinkImage(given('hang-3'), { maxBytes: MAX, signal: AbortSignal.abort(), worker }), null);
  assert.ok(performance.now() - t < 1000);
});

test('it works from another folder with nothing beside it, and does not keep the process alive', () => {
  const away = join(dir, 'a release', 'qq');
  mkdirSync(away, { recursive: true });
  writeFileSync(join(dir, 'a release', 'package.json'), '{"type":"module"}');
  for (const f of ['imageShrink.js', 'imageShrinkWorker.js', 'jpegCodec.js']) copyFileSync(join(CHANNEL, f), join(away, f));
  writeFileSync(join(away, 'in.jpg'), pillow('c420'));
  writeFileSync(join(away, 'run.js'), `import { readFileSync } from 'node:fs';
import { shrinkImage } from './imageShrink.js';
const hang = process.argv[2] === 'hang' ? new URL('./hang.js', import.meta.url) : undefined;
const wait = hang ? null : setInterval(() => {}, 1000);
shrinkImage(readFileSync(new URL('./in.jpg', import.meta.url)), { maxBytes: 100000, signal: new AbortController().signal, worker: hang }).then((out) => {
  console.log(out?.length > 100 ? 'smaller' : 'none');
  clearInterval(wait);
});
setTimeout(() => console.log('last thing to do'), 300);
`);
  writeFileSync(join(away, 'hang.js'), 'for (;;);\n');
  const run = (...args) => spawnSync(process.execPath, [join(away, 'run.js'), ...args], { cwd: tmpdir(), env: {}, encoding: 'utf8', timeout: 30000 });
  const good = run();
  assert.deepEqual([good.status, good.stdout.includes('smaller'), good.stderr], [0, true, '']);
  const hung = run('hang');
  assert.deepEqual([hung.signal, hung.stdout.trim(), hung.stderr], [null, 'last thing to do', ''], 'the process ended by itself with a worker still busy');
});

test('the files reach nothing but threads and each other', () => {
  const importsOf = (f) => [...readFileSync(join(CHANNEL, f), 'utf8').matchAll(/\bfrom '([^']+)'|\bimport\s*\(/g)].map((m) => m[1]).sort();
  assert.deepEqual(importsOf('jpegCodec.js'), []);
  assert.deepEqual(importsOf('imageShrinkWorker.js'), ['./jpegCodec.js', 'node:worker_threads']);
  assert.deepEqual([...new Set(importsOf('imageShrink.js'))], ['./jpegCodec.js', 'node:worker_threads']);
  assert.ok(importsOf('imageFetch.js').length > 2, 'control: imports are found');
});

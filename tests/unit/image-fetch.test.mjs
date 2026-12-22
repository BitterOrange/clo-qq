// Reading the pictures of one message (channels/qq/imageFetch.js): which addresses, how much, what is recognised, and
// what the log gets. A stubbed fetch; no network.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import '../harness/net-guard.mjs';
import { fetchImages, IMAGE_MAX_BYTES, IMAGE_MAX_SIDE, IMAGES_PER_TURN, imageAddress, loggedHost, readImageHeader } from '../../src/clo-plugin/lib/channels/qq/imageFetch.js';
import { IMAGE_HOSTS, isQqMediaHost } from '../../src/clo-plugin/lib/core/images.js';
import { sanitizeData } from '../../src/clo-plugin/lib/core/log.js';
import { gif, jpeg, png, webpL, webpLossy, webpX } from '../fixtures/pictures.mjs';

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

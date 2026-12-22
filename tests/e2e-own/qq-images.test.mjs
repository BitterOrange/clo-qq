// Pictures end to end on the own runtime: the real bot process, mock QQ, the provider mock of the run, and a loopback
// server standing in for QQ's media host. In test mode pictures are read from loopback only. Mock data only: which
// host QQ really uses, and how a real model reads a picture, is not shown here.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import { fullAt, nextId } from '../fixtures/qq-events.mjs';
import { png } from '../fixtures/pictures.mjs';
import { GROUP_A, GROUP_B, OWNER } from '../harness/shared.mjs';
import { startOwnStack, view } from '../harness/own.mjs';
import { testProvider } from '../harness/model-view.mjs';

const stacks = [];
let media;
let base;
const asked = [];
before(async () => {
  media = createServer((req, res) => {
    asked.push({ url: req.url, headers: req.headers });
    if (req.url.startsWith('/slow')) return;
    if (req.url.startsWith('/gone')) {
      res.statusCode = 404;
      res.end();
      return;
    }
    res.end(png(640, 480, 2000));
  });
  await new Promise((r) => media.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${media.address().port}`;
});
after(async () => {
  for (const s of stacks) {
    await s.stop().catch(() => {});
    s.cleanup();
  }
  media.closeAllConnections();
  await new Promise((r) => media.close(r));
});

const attachment = (path) => ({ content: '', content_type: 'image/png', filename: 'a.png', height: 480, size: 2000, width: 640, url: `${base}${path}?rkey=SECRET-RKEY` });
const withOwn = (text, path, o = {}) => fullAt(text, { ...o, extra: { attachments: [attachment(path)] } });
const quoting = (text, path, o = {}) => fullAt(text, { ...o, extra: { message_type: 103, msg_elements: [{ content: 'QUOTED-ELEMENT-TEXT', message_type: 0, attachments: [attachment(path)] }] } });
const pictureData = png(640, 480, 2000).toString('base64');

test('pictures in live: own and quoted ones reach the model as base64; an expired one is said; a group with the switch off reads none', { timeout: 300000 }, async () => {
  const s = await startOwnStack({
    label: 'images', provider: testProvider(), groups: { [GROUP_A]: { images: true }, [GROUP_B]: {} }, extraPorts: [Number(new URL(base).port)],
    script: () => ({ text: '是一张图。' }),
  });
  stacks.push(s);
  const ask = async (event, posts) => {
    s.send(event);
    await s.waitPosts(posts);
    return view(s.agentRequests().at(-1));
  };
  const message = (v) => JSON.parse(v.user.split('\n')[1]);
  const own = await ask(withOwn('这是什么', '/own'), 1);
  assert.deepEqual(own.images, [{ mediaType: 'image/png', data: pictureData }]);
  assert.deepEqual(message(own).images.map((i) => i.status), ['ok']);
  const quoted = await ask(quoting('这张呢', '/quoted'), 2);
  assert.equal(quoted.images.length, 1);
  assert.doesNotMatch(quoted.user, /QUOTED-ELEMENT-TEXT/, 'the quoted words stay unread');
  const gone = await ask(withOwn('这个呢', '/gone'), 3);
  assert.deepEqual([gone.images, message(gone).images.map((i) => i.status)], [[], ['failed']]);
  const off = await ask(withOwn('这是什么', '/off', { group: GROUP_B }), 4);
  assert.deepEqual([off.images, message(off).images], [[], undefined]);
  assert.deepEqual(asked.map((a) => a.url.split('?')[0]), ['/own', '/quoted', '/gone']);
  for (const a of asked) assert.equal(a.headers.authorization ?? a.headers['x-api-key'] ?? a.headers.cookie, undefined);

  // The owner quotes a picture and stops a reply whose picture is still being read.
  const id = nextId();
  const before = s.agentRequests().length;
  s.send(withOwn('慢慢看', '/slow', { id }));
  await waitFor(() => asked.some((a) => a.url.startsWith('/slow')));
  s.send(quoting('/stop', '/never', { member: OWNER }));
  const row = await s.waitRow(id);
  assert.equal(`${row.state}:${row.reason}`, 'failed:aborted');
  assert.equal(s.agentRequests().length, before, 'no model call');
  assert.deepEqual(s.reservations(id).map((r) => r.status), ['released']);
  assert.equal(asked.some((a) => a.url.startsWith('/never')), false);

  const trace = JSON.stringify([s.logs(), s.events()]);
  assert.match(trace, /image_read/, 'positive control');
  assert.doesNotMatch(trace, /SECRET-RKEY|\/own|\/quoted/);
  assert.equal(trace.includes(pictureData.slice(0, 40)), false);
});

async function waitFor(fn, ms = 10000) {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 20));
  }
}

// Pictures in the gate (user's decision, 2026-12-22): which turns read them, what a stop or a rejected picture does to
// the money, the limits, and that a quoted picture leaves commands alone. Real gate, store, ledger and policy.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import '../harness/net-guard.mjs';
import { shanghaiDay } from '../../src/clo-plugin/lib/core/ids.js';
import { searchDayCounter } from '../../src/clo-plugin/lib/core/providers/searchRegistry.js';
import { anthropicEffective, decisionOf, GROUP_A, makeEffective, makeHarness, MEMBER, MEMBER2, OWNER, ROOT, USAGE } from '../fixtures/inbound.mjs';

const ADDRESS = 'https://multimedia.nt.qq.com.cn/download?rkey=SECRET-RKEY';
const PICTURE = { mediaType: 'image/png', data: 'BASE64-DATA' };
const own = [{ from: 'own', url: ADDRESS }];
const quotedPic = [{ from: 'quoted', url: ADDRESS }];
const effOn = (over = {}) => {
  const e = makeEffective(over);
  e.qq.groups[GROUP_A].images = true;
  return e;
};
const withPicture = (images = own, over = {}) => ({ text: '这是什么 [图片]', body: '这是什么', placeholders: ['[图片]'], images, ...over });

// seen: the pictures each dispatched turn had at the moment it was dispatched (the gate drops them after).
function stack({ effective = effOn(), read, result, ...over } = {}) {
  const reads = [];
  const seen = [];
  const h = makeHarness({
    effective,
    readImages: async (images, opts) => {
      reads.push({ images, opts });
      return read ? read(images, opts, h) : images.map((i) => ({ from: i.from, status: 'ok', ...PICTURE }));
    },
    dispatch: async (turn) => {
      seen.push({ cls: turn.cls, on: turn.imagesOn === true, images: turn.images?.map(({ from, by, status }) => ({ from, ...(by ? { by } : {}), status })) });
      return result?.(turn, seen.length) ?? { started: true, hostError: false, aborted: false, usage: USAGE };
    },
    ...over,
  });
  return Object.assign(h, { reads, seen });
}

test('a real @ and a reply to her read the pictures; off, none are, and the turn says nothing of them', async () => {
  const h = stack();
  await h.sendAndFlush(h.at(withPicture()));
  assert.deepEqual(h.seen, [{ cls: 'at', on: true, images: [{ from: 'own', status: 'ok' }] }]);
  assert.deepEqual(h.reads[0].images, own);
  await h.sendAndFlush(h.at(withPicture(quotedPic)));
  assert.deepEqual(h.seen[1].images, [{ from: 'quoted', status: 'ok' }]);
  await h.sendAndFlush(h.at());
  assert.deepEqual(h.seen[2], { cls: 'at', on: true, images: undefined }, 'a follow-up is not told that the picture she just saw was never read');
  await h.close();
  const off = stack({ effective: makeEffective() });
  await off.sendAndFlush(off.at(withPicture()));
  assert.deepEqual(off.seen, [{ cls: 'at', on: false, images: undefined }]);
  assert.equal(off.reads.length, 0);
  await off.close();
});

test('never for an interjection, a line that hit a local rule or someone in danger; a judged name does', async () => {
  const h = stack({ decide: async () => decisionOf() });
  await h.sendAndFlush(h.event(withPicture(own, { text: '可洛，这是什么 [图片]', body: '可洛，这是什么' })));
  assert.deepEqual(h.seen.map((s) => [s.cls, s.images?.[0].status]), [['name_addressed', 'ok']]);
  await h.sendAndFlush(h.event(withPicture(own, { text: '有人知道这个怎么弄吗 [图片]', body: '有人知道这个怎么弄吗', senderId: MEMBER2 })));
  assert.equal(h.seen.at(-1).cls, 'interject', 'positive control: it did interject');
  assert.deepEqual([h.seen.at(-1).on, h.seen.at(-1).images], [false, undefined]);
  const crisis = JSON.parse(readFileSync(join(ROOT, 'policy', 'crisis-route.json'), 'utf8')).terms[0];
  await h.sendAndFlush(h.at(withPicture(own, { text: `${crisis} [图片]`, body: crisis })));
  assert.equal(h.seen.at(-1).on, false, 'an answer to a person in danger waits for no picture');
  const banned = '加我 约炮';
  assert.equal(h.policy.check(banned).hit, true, 'positive control');
  await h.sendAndFlush(h.at(withPicture(own, { text: `${banned} [图片]`, body: banned })));
  assert.equal(h.seen.at(-1).on, false);
  assert.equal(h.reads.length, 1);
  await h.close();
});

test('a quoted picture leaves the owner\'s /stop a command, and it stops a download without a charge', async () => {
  let started;
  const downloading = new Promise((r) => { started = r; });
  const h = stack({ read: (images, { signal }) => new Promise((resolve) => {
    started();
    signal.addEventListener('abort', () => resolve(images.map((i) => ({ from: i.from, status: 'failed' }))), { once: true });
  }) });
  const e = await h.send(h.at(withPicture(own, { senderId: MEMBER })));
  await downloading;
  const s = await h.send(h.at({ senderId: OWNER, text: '/stop [图片]', body: '/stop', placeholders: ['[图片]'], images: quotedPic }));
  await h.gate.idle();
  assert.equal(h.state(s), 'completed:cmd_owner');
  assert.equal(h.state(e), 'failed:aborted');
  assert.equal(h.seen.length, 0, 'the model is never asked');
  assert.deepEqual(h.reservations(e).map((r) => r.status), ['released']);
  assert.equal(h.ledger.spent().effectiveMicros, 0);
  await h.close();
});

test('a pause or the switch going off during the read: no paid call, or no pictures', async () => {
  const paused = stack({ read: (images, _o, x) => {
    x.store.setControl(`group_paused:${x.store.key(GROUP_A)}`, '1', 'test');
    return images.map((i) => ({ from: i.from, status: 'ok', ...PICTURE }));
  } });
  const e = await paused.sendAndFlush(paused.at(withPicture()));
  assert.equal(paused.state(e), 'paused:paused');
  assert.equal(paused.reads.length, 1, 'positive control: the pause came during the read');
  assert.equal(paused.seen.length, 0);
  assert.equal(paused.ledger.spent().effectiveMicros, 0);
  await paused.close();
  const off = stack({ read: (images, _o, x) => {
    x.eff.current = makeEffective();
    return images.map((i) => ({ from: i.from, status: 'ok', ...PICTURE }));
  } });
  await off.sendAndFlush(off.at(withPicture()));
  assert.deepEqual(off.seen, [{ cls: 'at', on: false, images: undefined }], 'answered, without them');
  await off.close();
});

test('ten picture turns per person an hour unless the config says otherwise; past them the words are answered', async () => {
  const h = stack();
  for (let i = 0; i < 11; i += 1) await h.sendAndFlush(h.at(withPicture()));
  assert.deepEqual(h.seen.map((s) => s.images[0].status), [...Array(10).fill('ok'), 'limited']);
  // An effective file from before the setting: the same default, for a person who has used none.
  const { picturesPerSenderPerHour: _, ...older } = h.eff.current.limits;
  const now = h.eff.current;
  h.eff.current = { ...now, limits: older };
  await h.sendAndFlush(h.at(withPicture()));
  assert.equal(h.seen.at(-1).images[0].status, 'limited');
  // Raised or lowered, it holds from the next message on.
  h.eff.current = { ...now, limits: { ...now.limits, picturesPerSenderPerHour: 12 } };
  await h.sendAndFlush(h.at(withPicture()));
  assert.equal(h.seen.at(-1).images[0].status, 'ok');
  h.eff.current = now;
  await h.sendAndFlush(h.at(withPicture(own, { senderId: MEMBER2 })));
  assert.equal(h.seen.at(-1).images[0].status, 'ok', 'another person has their own');
  await h.close();
});

test('a rejected picture costs nothing and is no provider failure; the person\'s are not read again that day', async () => {
  const h = stack({ result: (turn) => (turn.images?.some((i) => i.status === 'ok') ? { started: true, hostError: true, aborted: false, usage: null, imageRejected: 'explicit' } : null) });
  const e = await h.sendAndFlush(h.at(withPicture()));
  assert.equal(h.ledger.spent().effectiveMicros, 0);
  assert.deepEqual(h.reservations(e).map((r) => r.status), ['released']);
  assert.equal(h.store.getControl('paid_paused'), null);
  await h.sendAndFlush(h.at(withPicture()));
  assert.deepEqual(h.seen.at(-1).images, [{ from: 'own', status: 'off' }]);
  await h.sendAndFlush(h.at(withPicture(own, { senderId: MEMBER2 })));
  assert.equal(h.reads.length, 2, 'only this person\'s');
  h.advance(24 * 3600000);
  await h.sendAndFlush(h.at(withPicture()));
  assert.equal(h.reads.length, 3, 'the next day they are');
  await h.close();
});

test('unclear rejections blame nobody: three in a day stop pictures for everyone, once told, and paid work goes on', async () => {
  const h = stack({ result: (turn) => (turn.images?.some((i) => i.status === 'ok') ? { started: true, hostError: true, aborted: false, usage: null, imageRejected: 'unclear' } : null) });
  for (let i = 0; i < 4; i += 1) await h.sendAndFlush(h.at(withPicture()));
  assert.deepEqual(h.seen.map((s) => s.images[0].status), ['ok', 'ok', 'ok', 'off']);
  await h.sendAndFlush(h.at(withPicture(own, { senderId: MEMBER2 })));
  assert.equal(h.seen.at(-1).images[0].status, 'off');
  const alerts = h.store.q('SELECT kind FROM alerts').all().map((a) => a.kind);
  assert.equal(alerts.filter((k) => k === 'image_paused').length, 1);
  assert.equal(alerts.filter((k) => k === 'image_rejected').length, 3);
  assert.equal(h.store.getControl('paid_paused'), null);
  assert.ok(h.ledger.spent().effectiveMicros > 0, 'control: the two answered turns cost what they cost');
  await h.close();
});

test('a picture posted on its own: an @ within two minutes hears of it, by whom, and only its fact is kept', async () => {
  const h = stack();
  const alone = (senderId) => h.event({ senderId, text: '[图片]', body: '', placeholders: ['[图片]'], images: own });
  await h.sendAndFlush(alone(MEMBER2));
  await h.sendAndFlush(h.at({ text: '这是什么' }));
  assert.deepEqual(h.seen.at(-1).images, [{ from: 'earlier', by: 'other', status: 'not_read' }]);
  h.advance(130000);
  await h.sendAndFlush(h.at({ text: '这是什么' }));
  assert.equal(h.seen.at(-1).images, undefined, 'after two minutes it is forgotten');
  await h.sendAndFlush(alone(MEMBER));
  await h.send(h.at({ senderId: OWNER, text: '/new' }));
  await h.sendAndFlush(h.at({ text: '这是什么' }));
  assert.equal(h.seen.at(-1).images, undefined, '/new clears it');
  assert.equal(h.reads.length, 0);
  await h.close();
});

test('no picture address or bytes in a log line or any table', async () => {
  const h = stack();
  await h.sendAndFlush(h.at(withPicture()));
  assert.equal(h.reads.length, 1, 'positive control');
  const tables = h.store.q("SELECT name FROM sqlite_master WHERE type='table'").all().map((t) => t.name);
  const all = JSON.stringify([h.logs, ...tables.map((t) => h.store.q(`SELECT * FROM "${t}"`).all().map((r) => ({ ...r })))]);
  assert.doesNotMatch(all, /RKEY|multimedia|BASE64-DATA/);
  assert.equal(h.dispatched[0].images, undefined, 'the turn lets go of them when it ends');
  await h.close();
});

test('a quote with no picture to read is logged as none, without an address; a plain @ is not', async () => {
  const h = stack();
  await h.sendAndFlush(h.at({ text: '这是什么', msgType: 103 }));
  assert.deepEqual(h.logs.filter((l) => l.event === 'image_read').map((l) => [l.state, l.count]), [['none', 0]]);
  await h.sendAndFlush(h.at({ text: '这是什么' }));
  assert.equal(h.logs.filter((l) => l.event === 'image_read').length, 1);
  assert.deepEqual(h.seen.map((s) => [s.on, s.images]), [[true, undefined], [true, undefined]]);
  await h.close();
});

test('pictures and the inline search in one turn: both are there, and a rejected picture costs neither the reply nor a search', async () => {
  const effective = anthropicEffective({}, { hardCap: { kind: 'workspace_monthly', usd: 20, prepaidNoReload: true, at: '2000-01-01T00:00:00.000Z' } });
  effective.search = { provider: 'anthropic-web-search', model: null, baseUrl: effective.apiProvider.baseUrl, perAnswer: 2, perDay: 20, price: { requestUsd: 0.01 } };
  Object.assign(effective.qq.groups[GROUP_A], { search: true, images: true });
  let how = null;
  const offered = [];
  const h = stack({ effective, runtime: 'own', result: (turn) => {
    offered.push([turn.inlineSearch?.maxUses, turn.images?.[0].status]);
    return how ? { started: true, hostError: true, aborted: false, usage: null, imageRejected: how, inlineSearch: { used: null, queries: [], failed: 0, results: 0, cited: [] } } : null;
  } });
  const ok = await h.sendAndFlush(h.at(withPicture()));
  assert.ok(h.reservations(ok).some((r) => r.provider === 'search'), 'positive control: searches were claimed');
  const before = h.ledger.spent().effectiveMicros;
  const day = () => h.store.peekCounter(searchDayCounter(shanghaiDay(h.now())));
  const count = day();
  how = 'unclear';
  const e = await h.sendAndFlush(h.at(withPicture()));
  assert.deepEqual(offered, [[2, 'ok'], [2, 'ok']]);
  assert.ok(h.reservations(e).length >= 3, 'the reply and two claims');
  assert.ok(h.reservations(e).every((r) => r.status === 'released' || (r.status === 'settled' && r.actual_micros === 0)), JSON.stringify(h.reservations(e).map((r) => [r.provider, r.status, r.actual_micros])));
  assert.equal(h.ledger.spent().effectiveMicros, before);
  assert.equal(day(), count, 'nor a search of the day');
  await h.close();
});

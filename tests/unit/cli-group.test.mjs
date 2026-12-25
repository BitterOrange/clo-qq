// Group and owner management. Group IDs and sender IDs stay separate; validation runs before any write.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { clo, configOf, effectiveOf, enabledConfig, fakeProvider, GROUP_ID, makeRoot, OWNER_ID, readyForLive } from './_cli-helper.mjs';

const roots = [];
const root = (label, cfg) => {
  const r = makeRoot(label, cfg);
  roots.push(r);
  return r.root;
};
after(() => roots.forEach((r) => r.cleanup()));

test('add, owner, set, notice-done and remove keep both lists in step', async () => {
  const r = root('flow');
  const added = await clo(r, ['group', 'add', '测试群', '--id', GROUP_ID]);
  assert.equal(added.code, 0, added.err);
  assert.ok(!added.out.includes(GROUP_ID), 'the id is masked');
  let cfg = configOf(r);
  assert.deepEqual(cfg.qq.allowedGroupIds, [GROUP_ID]);
  assert.deepEqual(cfg.qq.groups[GROUP_ID], { label: '测试群', interject: false, nameMention: false, noticeGiven: false, displayNames: false }, 'everything off by default');
  assert.equal(effectiveOf(r).qq.groups[GROUP_ID].displayNames, false, 'a new group never gets names silently');
  assert.deepEqual(effectiveOf(r).qq.groups[GROUP_ID].ownerMemberIds, []);

  assert.equal((await clo(r, ['owner', 'add', '测试群', '--id', OWNER_ID])).code, 0);
  await clo(r, ['owner', 'add', '测试群', '--id', OWNER_ID]);
  cfg = configOf(r);
  assert.deepEqual(cfg.qq.owner.groupMember[GROUP_ID], [OWNER_ID], 'an owner is listed once');
  assert.ok(!cfg.qq.allowedGroupIds.includes(OWNER_ID), 'a member id never enters the group list');
  assert.deepEqual(effectiveOf(r).qq.groups[GROUP_ID].ownerMemberIds, [OWNER_ID]);

  assert.equal((await clo(r, ['group', 'set', '测试群', '--interject', 'on'])).code, 0);
  assert.equal(effectiveOf(r).qq.groups[GROUP_ID].interject, true);
  assert.equal(effectiveOf(r).qq.groups[GROUP_ID].nameMention, false);
  assert.equal((await clo(r, ['group', 'set', '测试群', '--interject', 'off', '--name-mention', 'on'])).code, 0);
  assert.equal(effectiveOf(r).qq.groups[GROUP_ID].interject, false);
  assert.equal(effectiveOf(r).qq.groups[GROUP_ID].nameMention, true);
  assert.equal((await clo(r, ['group', 'set', '测试群', '--interject', 'maybe'])).code, 1);
  assert.equal((await clo(r, ['group', 'set', '测试群'])).code, 1);

  assert.equal((await clo(r, ['group', 'notice-done', '测试群'])).code, 0);
  assert.equal(configOf(r).qq.groups[GROUP_ID].noticeGiven, true);

  const list = await clo(r, ['group', 'list']);
  assert.match(list.out, /测试群/);
  assert.ok(!list.out.includes(GROUP_ID));
  assert.ok(!list.out.includes(OWNER_ID));

  assert.equal((await clo(r, ['group', 'remove', '测试群'])).code, 0);
  cfg = configOf(r);
  assert.deepEqual(cfg.qq.allowedGroupIds, []);
  assert.deepEqual(cfg.qq.groups, {});
  assert.equal(cfg.qq.owner.groupMember[GROUP_ID], undefined);
  assert.deepEqual(effectiveOf(r).qq.groups, {});
  assert.match((await clo(r, ['group', 'list'])).out, /全部关闭/);
});

test('bad input changes nothing on disk', async () => {
  const r = root('bad');
  await clo(r, ['group', 'add', '甲', '--id', 'GROUPA000000']);
  const before = readFileSync(join(r, 'config.json'), 'utf8');
  for (const args of [
    ['group', 'add', '乙', '--id', 'HAS SPACE'],
    ['group', 'add', '乙'],
    ['group', 'add', '--id', 'GROUPB000000'],
    ['group', 'add', '甲', '--id', 'GROUPB000000'],
    ['group', 'add', '乙', '--id', 'GROUPA000000'],
    ['group', 'remove', '丙'],
    ['group', 'set', '丙', '--interject', 'on'],
    ['group', 'notice-done', '丙'],
    ['owner', 'add', '丙', '--id', 'M0000000000'],
    ['owner', 'add', '甲', '--id', 'HAS SPACE'],
    ['owner', 'add', '甲'],
    ['owner', 'nope'],
  ]) {
    const res = await clo(r, args);
    assert.notEqual(res.code, 0, args.join(' '));
    assert.equal(readFileSync(join(r, 'config.json'), 'utf8'), before, args.join(' '));
  }
});

test('IDs differing only by case are two groups', async () => {
  const r = root('case');
  assert.equal((await clo(r, ['group', 'add', '大写', '--id', 'ABCDEF123456'])).code, 0);
  assert.equal((await clo(r, ['group', 'add', '小写', '--id', 'abcdef123456'])).code, 0);
  assert.deepEqual(configOf(r).qq.allowedGroupIds, ['ABCDEF123456', 'abcdef123456']);
});

test('a new group cannot be added while live, since it would be admitted before anyone is told', async () => {
  const r = root('live');
  const provider = fakeProvider();
  await readyForLive(r, provider);
  assert.equal((await clo(r, ['mode', 'live'], { fetch: provider.fetch })).code, 0);
  const res = await clo(r, ['group', 'add', '新群', '--id', 'NEWGROUP000000']);
  assert.equal(res.code, 1);
  assert.match(res.err, /mode dry-run/);
  assert.equal(configOf(r).qq.groups.NEWGROUP000000, undefined);
});

test('group changes reach effective.json, which the running bot rereads; no host config is written', async () => {
  const r = root('noreload', enabledConfig());
  await clo(r, ['apply']);
  assert.equal(effectiveOf(r).qq.groups[GROUP_ID].interject, false, 'control: off before the change');
  assert.equal(effectiveOf(r).qq.groups.SECONDGROUP0000, undefined, 'control: the second group is not there yet');
  await clo(r, ['group', 'set', '测试群', '--interject', 'on']);
  await clo(r, ['group', 'add', '第二群', '--id', 'SECONDGROUP0000']);
  await clo(r, ['group', 'set', '测试群', '--display-names', 'on']);
  assert.equal(effectiveOf(r).qq.groups[GROUP_ID].interject, true);
  assert.equal(effectiveOf(r).qq.groups[GROUP_ID].displayNames, true);
  assert.notEqual(effectiveOf(r).qq.groups.SECONDGROUP0000, undefined);
  assert.equal(effectiveOf(r).qq.appId, 'FAKEAPPID000111');
  assert.ok(existsSync(join(r, '.runtime', 'clo', 'effective.json')), 'control: apply wrote its files');
  assert.ok(!existsSync(join(r, '.runtime', 'state', 'openclaw.json')), 'the own runtime has no host config');
});

test('--display-names: per group, on and off, shown by list and status, and a config without the field still means off', async () => {
  const r = root('names');
  await clo(r, ['group', 'add', '甲', '--id', 'GROUPA000000']);
  await clo(r, ['group', 'add', '乙', '--id', 'GROUPB000000']);
  const raw = JSON.parse(readFileSync(join(r, 'config.json'), 'utf8'));
  delete raw.qq.groups.GROUPA000000.displayNames;
  writeFileSync(join(r, 'config.json'), JSON.stringify(raw));
  assert.equal((await clo(r, ['apply'])).code, 0, 'an older config is valid');
  assert.equal(effectiveOf(r).qq.groups.GROUPA000000.displayNames, false);
  assert.match((await clo(r, ['status'])).out, /群 甲（[^）]*）：[^\n]*显示名 否/);

  const on = await clo(r, ['group', 'set', '甲', '--display-names', 'on']);
  assert.equal(on.code, 0, on.err);
  assert.match(on.out, /显示名 开/);
  assert.match(on.out, /D5/, 'the command says whose decision this is');
  assert.equal(configOf(r).qq.groups.GROUPA000000.displayNames, true);
  assert.equal(effectiveOf(r).qq.groups.GROUPA000000.displayNames, true);
  assert.equal(effectiveOf(r).qq.groups.GROUPB000000.displayNames, false, 'the other group is untouched');
  assert.match((await clo(r, ['status'])).out, /群 甲（[^）]*）：[^\n]*显示名 是/);
  assert.match((await clo(r, ['status'])).out, /群 乙（[^）]*）：[^\n]*显示名 否/);
  assert.match((await clo(r, ['group', 'list'])).out, /甲\t[^\n]*显示名 开/);

  const before = readFileSync(join(r, 'config.json'), 'utf8');
  assert.equal((await clo(r, ['group', 'set', '甲', '--display-names', 'maybe'])).code, 1);
  assert.equal(readFileSync(join(r, 'config.json'), 'utf8'), before, 'bad input changes nothing');

  const off = await clo(r, ['group', 'set', '甲', '--display-names', 'off']);
  assert.equal(off.code, 0);
  assert.ok(!off.out.includes('D5'));
  assert.equal(effectiveOf(r).qq.groups.GROUPA000000.displayNames, false);

  const bad = JSON.parse(readFileSync(join(r, 'config.json'), 'utf8'));
  bad.qq.groups.GROUPA000000.displayNames = 'on';
  writeFileSync(join(r, 'config.json'), JSON.stringify(bad));
  assert.notEqual((await clo(r, ['apply'])).code, 0, 'validation refuses anything but a boolean');
});

test('while live, the last group cannot be removed; another can, and dry-run opens the way', async () => {
  const r = root('lastgroup');
  const provider = fakeProvider();
  await readyForLive(r, provider);
  const cfg = configOf(r);
  cfg.qq.groups.SECONDGROUP0000 = { label: '第二群', interject: false, nameMention: false, noticeGiven: true };
  cfg.qq.allowedGroupIds.push('SECONDGROUP0000');
  cfg.qq.owner.groupMember.SECONDGROUP0000 = ['SECONDOWNER0000'];
  writeFileSync(join(r, 'config.json'), JSON.stringify(cfg));
  assert.equal((await clo(r, ['mode', 'live'], { fetch: provider.fetch })).code, 0);

  assert.equal((await clo(r, ['group', 'remove', '第二群'])).code, 0, 'a group that is not the last goes');
  assert.equal(effectiveOf(r).qq.groups.SECONDGROUP0000, undefined);

  const before = readFileSync(join(r, 'config.json'), 'utf8');
  const refused = await clo(r, ['group', 'remove', '测试群']);
  assert.equal(refused.code, 1);
  assert.match(refused.err, /最后一个群/);
  assert.match(refused.err, /clo mode dry-run/);
  assert.equal(readFileSync(join(r, 'config.json'), 'utf8'), before, 'nothing written');
  assert.equal(effectiveOf(r).mode, 'live');
  assert.ok(effectiveOf(r).qq.groups[GROUP_ID]);

  assert.equal((await clo(r, ['mode', 'dry-run'])).code, 0);
  assert.equal((await clo(r, ['group', 'remove', '测试群'])).code, 0);
  assert.deepEqual(effectiveOf(r).qq.groups, {});
});

test('a command refused by the config it would apply writes nothing, while live and over a model mismatch', async () => {
  const r = root('nowrite');
  const provider = fakeProvider();
  await readyForLive(r, provider);
  assert.equal((await clo(r, ['mode', 'live'], { fetch: provider.fetch })).code, 0);
  assert.equal((await clo(r, ['group', 'set', '测试群', '--interject', 'on'])).code, 0, 'positive control: a clean config goes through');

  const good = configOf(r);
  for (const [mutate, pattern] of [
    // D3 is the set's record (d3Records.js d3InForce): gone, and a hand-written acks.d3 in its place, it does not count.
    [(c) => { c.acks.d3 = 'typed by hand'; c.acks.d3Records = []; }, /d3/],
    [(c) => { c.claudeModel.id = 'anthropic/claude-sonnet-5.5'; }, /clo model refresh/],
  ]) {
    const edited = structuredClone(good);
    mutate(edited);
    writeFileSync(join(r, 'config.json'), JSON.stringify(edited));
    const before = readFileSync(join(r, 'config.json'), 'utf8');
    const effective = effectiveOf(r);
    for (const args of [['group', 'set', '测试群', '--interject', 'off'], ['group', 'notice-done', '测试群'], ['owner', 'add', '测试群', '--id', 'ANOTHEROWNER000']]) {
      const res = await clo(r, args);
      assert.equal(res.code, 1, args.join(' '));
      assert.match(res.err, pattern);
      assert.equal(readFileSync(join(r, 'config.json'), 'utf8'), before, args.join(' '));
    }
    assert.deepEqual(effectiveOf(r), effective);
  }
});

test('a group without an owner gets a Chinese reminder that names the next command; adding the owner clears it', async () => {
  const cfg = enabledConfig();
  cfg.qq.allowedGroupIds = [];
  cfg.qq.groups = {};
  cfg.qq.owner.groupMember = {};
  const r = root('ownerwarn', cfg);
  const added = await clo(r, ['group', 'add', '测试群', '--id', GROUP_ID]);
  assert.equal(added.code, 0, added.err);
  assert.match(added.out, /提醒：qq\.groups\.测试群 还没有 owner，live 会拒绝；下一步 clo owner add 测试群 --id <成员ID>/, 'positive control: the reminder is shown');
  assert.doesNotMatch(added.out, /has no owner|live will refuse/, 'no English left in it');
  assert.ok(!added.out.includes(GROUP_ID), 'the reminder carries the label, not the id');

  assert.equal((await clo(r, ['owner', 'add', '测试群', '--id', OWNER_ID])).code, 0);
  const set = await clo(r, ['group', 'set', '测试群', '--interject', 'on']);
  assert.equal(set.code, 0, set.err);
  assert.doesNotMatch(set.out, /还没有 owner/, 'with an owner there is no reminder');
});

test('the notice in the console: list shows how a group was told, --member-line switches the line, remove drops the records', async () => {
  const { fakeProvider, withDb } = await import('./_cli-helper.mjs');
  const r = root('notice');
  // A notice covers the models it named, so the models are locked first (a record without models covers Opus with Haiku).
  assert.equal((await clo(r, ['model', 'refresh'], { fetch: fakeProvider().fetch })).code, 0);
  assert.equal((await clo(r, ['group', 'add', '测试群', '--id', GROUP_ID])).code, 0);
  assert.equal((await clo(r, ['group', 'add', '第二群', '--id', 'SECONDGROUP0000AAAA'])).code, 0);
  let list = (await clo(r, ['group', 'list'])).out;
  assert.match(list, /测试群\t[^\n]*已告知 否\t提示行 开/, 'not told, and the line is on by default');
  withDb(r, (store) => {
    store.markNotice(store.key(GROUP_ID), { chat: 'openrouter', search: 'none' });
    store.markMemberNoticed(store.key(GROUP_ID), GROUP_ID, OWNER_ID);
  });
  list = (await clo(r, ['group', 'list'])).out;
  assert.match(list, /测试群\t[^\n]*已告知 是（\/clo notice；当时发的文字没有记下来，记下来是这个版本才有的，那之后改没改过不知道）\t/, 'told by /clo notice, by a record with no stamp of its text');
  assert.match(list, /第二群\t[^\n]*已告知 否/, 'positive control: the other group is still not told');

  const off = await clo(r, ['group', 'set', '测试群', '--member-line', 'off']);
  assert.equal(off.code, 0, off.err);
  assert.equal(configOf(r).qq.groups[GROUP_ID].memberLine, false);
  assert.equal(effectiveOf(r).qq.groups[GROUP_ID].memberLine, false);
  assert.equal((await clo(r, ['group', 'set', '测试群', '--member-line', 'maybe'])).code, 1);

  const done = await clo(r, ['group', 'notice-done', '第二群']);
  assert.match(done.out, /\/clo notice/, 'it names both ways');
  assert.doesNotMatch(done.out, /机器人自己不发声明/);

  const gone = await clo(r, ['group', 'remove', '测试群']);
  assert.equal(gone.code, 0, gone.err);
  withDb(r, (store) => {
    assert.equal(store.noticeOf(store.key(GROUP_ID)), null);
    assert.equal(store.q('SELECT COUNT(*) AS n FROM notice_members').get().n, 0);
  });
});

test('--images: off by default, turning it on says what is sent, clears the notice, and is refused in live; off needs neither', async () => {
  const r = root('images');
  await clo(r, ['group', 'add', '测试群', '--id', GROUP_ID]);
  await clo(r, ['group', 'notice-done', '测试群']);
  assert.equal(effectiveOf(r).images, undefined, 'no group reads pictures: the effective file is as before');
  assert.match((await clo(r, ['group', 'list'])).out, /看图 关/);
  const on = await clo(r, ['group', 'set', '测试群', '--images', 'on']);
  assert.equal(on.code, 0, on.err);
  assert.match(on.out, /已告知.*没有本地过滤.*§4\.2.*\/clo notice/s);
  assert.deepEqual([configOf(r).qq.groups[GROUP_ID].images, configOf(r).qq.groups[GROUP_ID].noticeGiven], [true, false]);
  assert.deepEqual(effectiveOf(r).images, { hosts: [] });
  assert.equal(effectiveOf(r).qq.groups[GROUP_ID].images, true);
  await clo(r, ['group', 'notice-done', '测试群']);
  await clo(r, ['group', 'set', '测试群', '--images', 'on']);
  assert.equal(configOf(r).qq.groups[GROUP_ID].noticeGiven, true, 'already on: nothing to tell again');
  assert.equal((await clo(r, ['group', 'set', '测试群', '--images', 'off'])).code, 0);
  assert.deepEqual([configOf(r).qq.groups[GROUP_ID].noticeGiven, effectiveOf(r).images], [true, undefined]);
  assert.equal((await clo(r, ['group', 'set', '测试群', '--images', 'maybe'])).code, 1);
  const file = join(r, 'config.json');
  writeFileSync(file, JSON.stringify({ ...configOf(r), mode: 'live' }));
  const refused = await clo(r, ['group', 'set', '测试群', '--images', 'on']);
  assert.equal(refused.code, 1);
  assert.match(refused.err, /live 下不能打开群的看图/);
  assert.notEqual(configOf(r).qq.groups[GROUP_ID].images, true);
});

test('--follow-up: off by default, allowed in live, leaves the group told, and says where it works, what members do and why to send the notice again', async () => {
  const { withDb } = await import('./_cli-helper.mjs');
  // The hint about plain messages, first with no database at all.
  const none = /没有一条不带 @ 的消息：群主可能没有开，也可能只是没人说话。没开的话，请群主先开。/;
  const bare = root('follow-up-nodb');
  await clo(bare, ['group', 'add', '测试群', '--id', GROUP_ID]);
  assert.match((await clo(bare, ['group', 'set', '测试群', '--follow-up', 'on'])).out, none);

  const r = root('follow-up');
  const provider = fakeProvider();
  await readyForLive(r, provider);
  assert.match((await clo(r, ['group', 'list'])).out, /看图 关\t追问 关\t语气 稳重\t已告知 是/);
  assert.match((await clo(r, ['status'])).out, /看图 否，追问 否，语气 稳重，已告知 是/);
  assert.equal(effectiveOf(r).qq.groups[GROUP_ID].followUp, undefined, 'the effective file is as before');
  assert.equal((await clo(r, ['mode', 'live'], { fetch: provider.fetch })).code, 0);

  const on = await clo(r, ['group', 'set', '测试群', '--follow-up', 'on']);
  assert.equal(on.code, 0, on.err);
  assert.equal(effectiveOf(r).mode, 'live', 'still live, where --images on is refused');
  assert.equal((await clo(r, ['group', 'set', '测试群', '--images', 'on'])).code, 1);
  assert.deepEqual([configOf(r).qq.groups[GROUP_ID].followUp, configOf(r).qq.groups[GROUP_ID].noticeGiven], [true, true], 'still told');
  assert.equal(effectiveOf(r).qq.groups[GROUP_ID].followUp, true);
  assert.match(on.out, /^群 测试群：.*看图 关，追问 开，语气 稳重。$/m);
  assert.match(on.out, /3 分钟内，那个人接着说的话不用再 @.*判定模型.*最多连着 3 次/);
  assert.match(on.out, /（引用别人、@ 别人、只有表情的不看）.*判定说不是，或她自己选择不说话，就要重新 @ 她。/, 'only a judged no and her own silence close it');
  assert.match(on.out, /只在群主开了“获取群内全部消息”（全量消息）的群里起作用/);
  assert.match(on.out, /3 分钟内直接接着说就行，不用再 @，也不要引用谁的话/);
  assert.match(on.out, /不清除这个群的“已告知”。告知文字里现在多了一句追问的说明，建议在群里 @可洛 再发一次 \/clo notice/);
  // The hint with only an @ on record, with a plain message, and further down with rows that cannot be read.
  const row = (id, cls) => withDb(r, (store) => {
    store.claimEvent({ eventKey: store.key(id), groupKey: store.key(GROUP_ID), receivedAt: Date.UTC(2026, 11, 24, 6, 0, 0) });
    store.setClass(store.key(id), cls);
  });
  const again = async () => (await clo(r, ['group', 'set', '测试群', '--follow-up', 'on'])).out;
  row('FAKEREACHAT', 'at');
  assert.match(await again(), none, 'an @ proves nothing');
  row('FAKEREACHPLAIN', 'ordinary');
  const seen = await again();
  assert.match(seen, /最近一条不带 @ 的消息在 2026-12-24 14:00:00，那时是开着的。/);
  assert.doesNotMatch(seen, none);
  assert.match((await clo(r, ['group', 'list'])).out, /追问 开/);
  assert.match((await clo(r, ['status'])).out, /追问 是/);

  const off = await clo(r, ['group', 'set', '测试群', '--follow-up', 'off']);
  assert.equal(off.code, 0, off.err);
  assert.match(off.out, /追问 关，语气 稳重。$/m);
  assert.doesNotMatch(off.out, /全量消息|建议/, 'turning it off says nothing more');
  assert.deepEqual([configOf(r).qq.groups[GROUP_ID].noticeGiven, effectiveOf(r).qq.groups[GROUP_ID].followUp], [true, undefined]);
  // Another switch alone does not print it, and does not write this one.
  const other = await clo(r, ['group', 'set', '测试群', '--name-mention', 'on']);
  assert.match(other.out, /点名 开.*追问 关，语气 稳重。/);
  assert.doesNotMatch(other.out, /全量消息/);
  assert.equal(effectiveOf(r).mode, 'live');
  const bad = await clo(r, ['group', 'set', '测试群', '--follow-up', 'maybe']);
  assert.deepEqual([bad.code, configOf(r).qq.groups[GROUP_ID].followUp], [1, false]);
  assert.match((await clo(r, ['group', 'set', '测试群'])).err, /--follow-up/);

  // Rows that cannot be read cost only the hint: the switch is saved before they are looked at.
  withDb(r, (store) => store.q('ALTER TABLE sends RENAME COLUMN updated_at TO gone').run());
  const broken = await clo(r, ['group', 'set', '测试群', '--follow-up', 'on']);
  assert.deepEqual([broken.code, configOf(r).qq.groups[GROUP_ID].followUp], [0, true], `saved all the same ${broken.err}`);
  assert.match(broken.out, /消息记录现在读不了，看不出有没有收到过不带 @ 的消息/);
});

// ---- how a group was told, and clo group notice-show (decisions of 2026-12-24) ----

const NOTICE_GROUPS = [
  ['本人告知', 'FAKEGROUPOPENID0TOLD00'],
  ['文字没变', 'FAKEGROUPOPENID0TOLD01'],
  ['文字改过', 'FAKEGROUPOPENID0TOLD02'],
  ['没有标记', 'FAKEGROUPOPENID0TOLD03'],
  ['还没告知', 'FAKEGROUPOPENID0TOLD04'],
  ['关了搜索', 'FAKEGROUPOPENID0TOLD05'],
];
// A root with those groups, the models locked (the notice names them), and a /clo notice record for each as its label says.
async function noticeRoot(label) {
  const { fakeProvider, withDb } = await import('./_cli-helper.mjs');
  const { loadNoticeLines, noticePartsOf, noticeStampOf, noticeVariantOf } = await import('../../src/clo-plugin/lib/core/notice.js');
  const cfg = enabledConfig();
  cfg.qq.allowedGroupIds = NOTICE_GROUPS.map(([, id]) => id);
  cfg.qq.groups = Object.fromEntries(NOTICE_GROUPS.map(([name, id]) => [id, { label: name, interject: false, nameMention: false, noticeGiven: name === '本人告知' }]));
  cfg.qq.owner.groupMember = Object.fromEntries(NOTICE_GROUPS.map(([, id]) => [id, [OWNER_ID]]));
  const r = root(label, cfg);
  assert.equal((await clo(r, ['model', 'refresh'], { fetch: fakeProvider().fetch })).code, 0);
  const eff = effectiveOf(r);
  const lines = loadNoticeLines(eff.contentPolicy.noticeFile);
  const idOf = Object.fromEntries(NOTICE_GROUPS);
  const variant = noticeVariantOf(eff, idOf['文字没变']);
  const stampOf = (v) => noticeStampOf(noticePartsOf(lines, v).parts);
  // Told while its search was on (another variant's text), search turned off since: still told, text unchanged.
  const withSearch = { ...variant, search: 'openrouter-sonar' };
  withDb(r, (store) => {
    store.markNotice(store.key(idOf['本人告知']), { ...variant, text: 'fedcba9876543210' });
    store.markNotice(store.key(idOf['文字没变']), { ...variant, text: stampOf(variant) });
    store.markNotice(store.key(idOf['文字改过']), { ...variant, text: 'fedcba9876543210' });
    store.markNotice(store.key(idOf['没有标记']), { ...variant });
    store.markNotice(store.key(idOf['关了搜索']), { ...withSearch, text: stampOf(withSearch) });
  });
  return { r, eff, lines, idOf, variant, stamp: stampOf(variant) };
}
const TOLD = {
  本人告知: '是（你本人告知的，用的是你自己的话，程序不知道内容）',
  文字没变: '是（/clo notice，告知文字那之后没有改过）',
  文字改过: '是（/clo notice；那之后告知文字改过，重不重发由你定。看现在的文字：clo group notice-show 文字改过）',
  没有标记: '是（/clo notice；当时发的文字没有记下来，记下来是这个版本才有的，那之后改没改过不知道）',
  关了搜索: '是（/clo notice，告知文字那之后没有改过）',
};

test('clo group list and clo status word how each group was told; a changed text leaves the group told', async () => {
  const { r, idOf } = await noticeRoot('told-words');
  const list = (await clo(r, ['group', 'list'])).out;
  const status = (await clo(r, ['status'])).out;
  for (const [name, words] of Object.entries(TOLD)) {
    assert.ok(list.split('\n').some((l) => l.startsWith(`${name}\t`) && l.includes(`\t已告知 ${words}\t`)), `list: ${name}`);
    assert.ok(status.split('\n').some((l) => l.startsWith(`群 ${name}（`) && l.includes(`，已告知 ${words}，owner`)), `status: ${name}`);
  }
  assert.ok(list.split('\n').some((l) => l.startsWith('还没告知\t') && l.includes('\t已告知 否\t')), 'positive control: a group that is not told');
  assert.ok(status.includes('已告知 否（live 下只回 owner 命令和 /clo notice）'));
  const json = JSON.parse((await clo(r, ['status', '--json'])).out);
  assert.deepEqual(Object.fromEntries(json.groups.map((g) => [g.label, g.noticeText])), { 本人告知: 'own_words', 文字没变: 'same', 文字改过: 'changed', 没有标记: 'unknown', 还没告知: null, 关了搜索: 'same' });
  for (const id of Object.values(idOf)) assert.ok(!`${list}${status}${JSON.stringify(json)}`.includes(id), 'no raw id');
  // The texts cannot be read now: a record with a stamp cannot be compared, and says that (not "not recorded").
  const effFile = join(r, '.runtime', 'clo', 'effective.json');
  const eff = effectiveOf(r);
  writeFileSync(effFile, JSON.stringify({ ...eff, contentPolicy: { ...eff.contentPolicy, noticeFile: join(r, 'no-such-lines.json') } }));
  const blind = (await clo(r, ['group', 'list'])).out;
  assert.ok(blind.split('\n').some((l) => l.startsWith('文字改过\t') && l.includes('已告知 是（/clo notice；现在的告知文字读不出来，那之后改没改过比不了）')));
  assert.ok(blind.split('\n').some((l) => l.startsWith('没有标记\t') && l.includes(TOLD.没有标记)), 'a record with no stamp still says that nothing was recorded');
  assert.ok(blind.split('\n').some((l) => l.startsWith('还没告知\t') && l.includes('\t已告知 否\t')));
});

test('clo group notice-show: read-only, for one group or all, with the stamp, the member line, how the group was told and the two closing sentences', async () => {
  const { statSync, readdirSync } = await import('node:fs');
  const { withDb, dbOf } = await import('./_cli-helper.mjs');
  const { noticePartsOf } = await import('../../src/clo-plugin/lib/core/notice.js');
  const { r, lines, variant, stamp, idOf } = await noticeRoot('notice-show');
  await clo(r, ['group', 'set', '还没告知', '--member-line', 'off']);
  const watched = ['config.json', join('.runtime', 'clo', 'effective.json'), join('.runtime', 'clo', 'clo.db')].map((f) => join(r, f));
  const snapshot = () => JSON.stringify({
    files: watched.map((f) => [statSync(f).mtimeMs, statSync(f).size]),
    runtime: readdirSync(join(r, '.runtime'), { recursive: true }).map(String).filter((n) => !/clo\.db-(wal|shm)$/.test(n)).sort(),
    rows: withDb(r, (store) => ['events', 'sends', 'control', 'counters', 'alerts'].map((t) => store.q(`SELECT COUNT(*) AS n FROM ${t}`).get().n)),
    // The event log, when an earlier command made one: not a byte more.
    log: existsSync(join(r, '.runtime', 'logs', 'events.jsonl')) ? statSync(join(r, '.runtime', 'logs', 'events.jsonl')).size : null,
  });
  const before = snapshot();
  const CLOSING = '这些告知文字还是草稿，你还没有确认过。真发的时候还要过内容检查、发送限额和 QQ 的回复期限，这里都没有查；这条命令什么都不发，什么都不改。';
  const parts = noticePartsOf(lines, variant).parts;
  assert.ok(parts.length >= 1, 'positive control: there is a text to show');

  const one = await clo(r, ['group', 'notice-show', '文字没变']);
  assert.equal(one.code, 0, one.err);
  const out = one.out.split('\n');
  assert.equal(out[0], `群 文字没变：现在是 dry-run，/clo notice 不会发出。到了 live，按现在的设置她会回下面 ${parts.length} 段（对话接口 openrouter，这个群的搜索 关，看图 关；主模型 Opus 5.5，判定模型 Haiku 5.5）。文字标记 ${stamp}。`);
  let at = 1;
  parts.forEach((p, i) => {
    assert.equal(out[at], `—— 第 ${i + 1} 段（${[...p].length} 字，上限 1500）——`);
    const body = p.split('\n');
    assert.deepEqual(out.slice(at + 1, at + 1 + body.length), body, `part ${i + 1}, unchanged`);
    at += 1 + body.length;
  });
  assert.equal(out[at], `—— 以上 ${parts.length} 段 ——`);
  assert.equal(out[at + 1], `每个成员第一次得到她的回答时，那条回复末尾另加一行：${lines.memberLine}`);
  assert.match(out[at + 2], /^这个群：已告知（\/clo notice，\d{4}-\d\d-\d\d \d\d:\d\d:\d\d）。当时发的就是上面这几段。$/);
  assert.equal(out[at + 3], CLOSING);
  assert.equal(out.slice(at + 4).join(''), '', 'nothing after the closing sentences');

  // Every group, in the order of the list; each ends with how it was told, and the closing sentences come once.
  const all = await clo(r, ['group', 'notice-show']);
  assert.equal(all.code, 0, all.err);
  assert.deepEqual(all.out.split('\n').filter((l) => /^群 [^：]+：现在/.test(l)).map((l) => /^群 ([^：]+)：/.exec(l)[1]), NOTICE_GROUPS.map(([name]) => name));
  const toldLines = all.out.split('\n').filter((l) => l.startsWith('这个群：'));
  assert.deepEqual(toldLines.map((l) => l.replace(/，\d{4}-\d\d-\d\d \d\d:\d\d:\d\d/, '，<时间>')), [
    '这个群：已告知（你本人告知的，用的是你自己的话，程序不知道内容）。',
    '这个群：已告知（/clo notice，<时间>）。当时发的就是上面这几段。',
    '这个群：已告知（/clo notice，<时间>）。那之后告知文字改过，当时发的和现在的不一样。已告知的记录没有动，重不重发由你定。',
    '这个群：已告知（/clo notice，<时间>）。当时发的文字没有记下来（记下来是这个版本才有的），那之后改没改过不知道。',
    '这个群：还没有告知（live 下只回 owner 命令和 /clo notice）。',
    '这个群：已告知（/clo notice，<时间>）。当时这个群的搜索或看图开着，发的是那种设置下的文字，和上面的不同；那一版文字之后没有改过。',
  ]);
  assert.equal(all.out.split(CLOSING).length, 2, 'the closing sentences, once');
  assert.match(all.out, /这个群的提示行关着：成员第一次得到她的回答时，回复末尾不加那一行（clo group set 还没告知 --member-line on 打开）。/);
  for (const id of [...Object.values(idOf), OWNER_ID]) assert.ok(!all.out.includes(id), 'no raw id');
  assert.equal(snapshot(), before, 'nothing was written or logged: the files, the rows, the folder and the event log are as they were');
  // Positive control: the snapshot does see a write.
  await clo(r, ['group', 'set', '还没告知', '--member-line', 'on']);
  assert.notEqual(snapshot(), before);

  const unknown = await clo(r, ['group', 'notice-show', '没有这个群']);
  assert.equal(unknown.code, 1);
  assert.equal(unknown.out, '');
});

test('clo group notice-show says why a notice could not be sent now, and still exits 0', async () => {
  const { r, eff } = await noticeRoot('notice-show-cannot');
  const effFile = join(r, '.runtime', 'clo', 'effective.json');
  const show = async () => {
    const res = await clo(r, ['group', 'notice-show', '文字没变']);
    assert.equal(res.code, 0, res.err);
    return res.out;
  };
  assert.match(await show(), /^群 文字没变：现在是 dry-run，\/clo notice 不会发出。到了 live，/, 'positive control: it can be shown');
  const write = (over) => writeFileSync(effFile, JSON.stringify({ ...eff, ...over }));

  write({ models: { ...eff.models, primary: { ...eff.models.primary, id: 'anthropic/fake-opus' } } });
  let out = await show();
  assert.match(out, /^群 文字没变：现在发不出告知：告知文字里填不出现在的型号名。$/m);
  assert.doesNotMatch(out, /—— 第 1 段/, 'no part is printed, so no placeholder is');
  assert.doesNotMatch(out, /[{}]/);
  assert.match(out, /这个群：还没有告知/, 'and the record no longer covers the models in use');

  write({ qq: { ...eff.qq, maxPartChars: 100 } });
  assert.match(await show(), /现在发不出告知：告知文字太长（现在是 2 段，最长的一段 \d+ 字；最多 4 段，每段最多 100 字）。/);

  write({ contentPolicy: { ...eff.contentPolicy, noticeFile: join(r, 'no-such-lines.json') } });
  assert.match(await show(), /现在发不出告知：告知文字读不了。/);

  // An effective file this build cannot read (a provider kind it does not know) is no effective file.
  write({ apiProvider: { kind: 'other', name: 'x' } });
  assert.match(await show(), /现在发不出告知：读不到运行配置（还没有生成，或这个版本读不了），先 clo apply。/);

  write({ qq: { ...eff.qq, groups: {} } });
  assert.match(await show(), /现在发不出告知：运行配置里没有这个群（QQ 没有启用，或改了 config\.json 之后还没有 clo apply）。/);

  write({ mode: 'live' });
  assert.match(await show(), /^群 文字没变：现在 owner 在群里 @可洛 发 \/clo notice，她会回下面 2 段（/, 'live words it as what she sends now');

  // No effective file at all: said for the group, with how it was told as far as that can be known.
  const { rmSync } = await import('node:fs');
  rmSync(effFile);
  out = await show();
  assert.match(out, /现在发不出告知：读不到运行配置（还没有生成，或这个版本读不了），先 clo apply。/);
  assert.match(out, /这些告知文字还是草稿/);
});

test('--tone: steady by default, both spellings, allowed in live, clears nothing, and says in plain words what changes and what never does', async () => {
  const r = root('tone');
  const provider = fakeProvider();
  await readyForLive(r, provider);
  assert.match((await clo(r, ['group', 'list'])).out, /语气 稳重/);
  const steadyJson = JSON.parse((await clo(r, ['status', '--json'])).out);
  assert.deepEqual(steadyJson.groups.map((g) => g.tone), ['steady']);
  assert.equal((await clo(r, ['mode', 'live'], { fetch: provider.fetch })).code, 0);
  const before = configOf(r);
  const wasEffective = effectiveOf(r);
  assert.equal(JSON.stringify(wasEffective).includes('"tone"'), false);

  const on = await clo(r, ['group', 'set', '测试群', '--tone', '风趣']);
  assert.equal(on.code, 0, on.err);
  assert.equal(effectiveOf(r).mode, 'live');
  assert.equal(effectiveOf(r).qq.groups[GROUP_ID].tone, 'playful');
  assert.deepEqual(configOf(r).qq.groups[GROUP_ID], { ...before.qq.groups[GROUP_ID], tone: 'playful' }, 'nothing else of the group changed, the told mark included');
  assert.deepEqual(configOf(r).compliance, before.compliance, 'nor the D3 records');
  assert.match(on.out, /^群 测试群：.*语气 风趣。$/m);
  assert.match(on.out, /从下一条消息起，不用重启/);
  assert.match(on.out, /不变的：内容范围，她坦诚自己是 AI，该不该接话.*难过、有危险，或认真问医疗、法律、钱的事/);
  assert.match(on.out, /危险消息（.*一小时内.*）和命中本地规则的消息，程序不给她这段语气。.*不能保证/);
  assert.match(on.out, /不清除这个群的“已告知”，也不用重新记录 D3。.*--tone 稳重/);
  assert.match((await clo(r, ['group', 'list'])).out, /语气 风趣/);
  assert.match((await clo(r, ['status'])).out, /语气 风趣/);
  assert.deepEqual(JSON.parse((await clo(r, ['status', '--json'])).out).groups.map((g) => g.tone), ['playful']);
  // Another switch neither prints it nor changes it.
  const other = await clo(r, ['group', 'set', '测试群', '--name-mention', 'on']);
  assert.match(other.out, /语气 风趣。/);
  assert.doesNotMatch(other.out, /不变的/);
  await clo(r, ['group', 'set', '测试群', '--name-mention', before.qq.groups[GROUP_ID].nameMention ? 'on' : 'off']);

  const off = await clo(r, ['group', 'set', '测试群', '--tone', 'steady']);
  assert.equal(off.code, 0, off.err);
  assert.match(off.out, /现在是稳重/);
  assert.deepEqual(configOf(r).qq.groups[GROUP_ID], before.qq.groups[GROUP_ID], 'the config is as it was');
  assert.deepEqual({ ...effectiveOf(r), generatedAt: null }, { ...wasEffective, generatedAt: null });
  assert.equal((await clo(r, ['group', 'set', '测试群', '--tone', 'playful'])).code, 0);
  assert.equal(configOf(r).qq.groups[GROUP_ID].tone, 'playful');
  for (const args of [['--tone', '搞笑'], ['--tone']]) {
    const bad = await clo(r, ['group', 'set', '测试群', ...args]);
    assert.deepEqual([bad.code, configOf(r).qq.groups[GROUP_ID].tone], [1, 'playful']);
    assert.match(bad.err, /--tone 只能是 稳重 或 风趣/);
  }
  assert.match((await clo(r, ['group', 'set', '测试群'])).err, /--tone/);
});

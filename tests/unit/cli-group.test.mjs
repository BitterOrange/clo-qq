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
  assert.match(list, /测试群\t[^\n]*已告知 是（\/clo notice）/);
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

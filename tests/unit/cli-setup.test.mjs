// clo setup: the wizard in a terminal stand-in. A test editor fills .env, the ID capture is seeded the way the bot
// records it, and the start is a stand-in (dev layout) or stub systemctl and loginctl (server layout, Linux only).
// Nothing reaches a real editor, QQ, systemd or provider.
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { maskId } from '../../src/cli/common.mjs';
import { IS_WINDOWS } from '../../src/cli/platform.mjs';
import { editorOf } from '../../src/cli/setup.mjs';
import { APP_ID, baseConfig, clo, configOf, effectiveOf, enabledConfig, FAKE_SECRET, fakeProvider, fakeTerminal, GROUP_ID, makeRoot, OWNER_ID, withDb } from './_cli-helper.mjs';

const LINUX_ONLY = process.platform === 'linux' ? false : 'Linux only: the server layout and systemd user units';
const BASH = ['/bin/bash', '/usr/bin/bash'].find((p) => existsSync(p));
const OTHER_MEMBER = 'FAKEOTHERMEMBER000CCC';
const roots = [];
const root = (label, cfg) => {
  const r = makeRoot(label, cfg);
  roots.push(r);
  return r;
};
after(() => roots.forEach((r) => r.cleanup()));

// A test editor: appends the QQ credentials to the file it is given, as the owner would type them.
function editorScript(base) {
  const file = join(base, 'editor.mjs');
  writeFileSync(file, `import { appendFileSync } from 'node:fs';\nappendFileSync(process.argv[2], 'CLO_QQ_APP_ID=${APP_ID}\\nCLO_QQ_APP_SECRET=${FAKE_SECRET}\\n');\n`);
  return file;
}

const readyConfig = () => {
  const cfg = baseConfig();
  cfg.qq.enabled = true;
  cfg.qq.appId = APP_ID;
  cfg.qq.apiBaseUrl = 'http://127.0.0.1:9';
  cfg.qq.tokenBaseUrl = 'http://127.0.0.1:9';
  return cfg;
};

// The bot as setup sees it after a start: a READY in clo.db.
const markReady = (r) => withDb(r, (store) => {
  store.setControl('last_ready_at', Date.now(), 'test');
  store.setControl('heartbeat_at', Date.now(), 'test');
  store.setControl('ready_username', 'clo-test-bot', 'test');
});

// What the bot records in dry-run when the owner @s it in a group: the owner first, then another member.
const seedCapture = (r) => () => {
  withDb(r, (store) => {
    store.recordDiscovery({ groupId: GROUP_ID, memberId: OWNER_ID });
    store.recordDiscovery({ groupId: GROUP_ID, memberId: OTHER_MEMBER });
  });
  return 'y';
};

test('no terminal: refused before anything is written', async () => {
  const { root: r } = root('setup-notty', null);
  rmSync(join(r, '.env'));
  const term = fakeTerminal(['y', APP_ID], { interactive: false });
  const res = await clo(r, ['setup'], { terminal: term });
  assert.equal(res.code, 1);
  assert.match(res.err, /clo setup 要在终端里运行/);
  assert.equal(term.asked, 0);
  assert.equal(existsSync(join(r, 'config.json')), false);
  assert.equal(existsSync(join(r, '.env')), false);
});

test('live: refused, nothing asked', async () => {
  const { root: r } = root('setup-live', enabledConfig());
  const cfg = configOf(r);
  cfg.mode = 'live';
  writeFileSync(join(r, 'config.json'), `${JSON.stringify(cfg, null, 2)}\n`);
  const term = fakeTerminal(['y']);
  const res = await clo(r, ['setup'], { terminal: term });
  assert.equal(res.code, 1);
  assert.match(res.err, /现在是 live/);
  assert.equal(term.asked, 0);
});

test('from nothing: .env copied and filled in the editor, never read; AppID written; no start; D3 left for after the lock; stops in dry-run', async () => {
  const { root: r, base } = root('setup-fresh', null);
  rmSync(join(r, '.env'));
  const term = fakeTerminal(['y', APP_ID, '', 'never read: no D3 question before the lock', 'y']);
  const res = await clo(r, ['setup'], { terminal: term, env: { CLO_TEST_EDITOR: editorScript(base) } });
  assert.equal(res.code, 0, `${res.out}${res.err}`);
  const env = readFileSync(join(r, '.env'), 'utf8');
  assert.match(env, /^CLO_QQ_APP_SECRET=FAKE-QQ-SECRET/m, 'positive control: the editor wrote the secret');
  assert.match(env, /^# Copy to \.env/m, 'copied from .env.example');
  if (!IS_WINDOWS) assert.equal(statSync(join(r, '.env')).mode & 0o777, 0o600);
  assert.ok(!res.out.includes(FAKE_SECRET) && !res.err.includes(FAKE_SECRET), 'setup never shows .env');
  const cfg = configOf(r);
  assert.equal(cfg.qq.appId, APP_ID);
  assert.equal(cfg.qq.enabled, true);
  assert.equal(cfg.mode, 'dry-run');
  assert.equal(effectiveOf(r).mode, 'dry-run');
  // Nothing is locked yet: no recipient set to file a D3 under (d3Records.js), so nothing is asked.
  assert.equal(cfg.acks.d3, '');
  assert.match(res.out, /模型还没锁定，D3 留到以后：.*先锁定模型/);
  assert.doesNotMatch(res.out, /请输入你的决定/);
  assert.equal(cfg.acks.identityConfirmedAppId, '', 'identity is never acked by setup');
  assert.equal(cfg.acks.q0Recorded, false, 'nor Q0');
  assert.match(res.out, /没有启动/);
  assert.match(res.out, /clo ack identity/);
  assert.match(res.out, /只做了离线测试/);
  assert.ok(!res.out.includes(APP_ID), 'the AppID is shown masked');
  assert.match(res.out, new RegExp(maskId(APP_ID)));
});

test('an AppID of the wrong shape is asked again; an empty answer stops the wizard with exit 1', async () => {
  const { root: r } = root('setup-appid', null);
  const term = fakeTerminal(['', 'not an id!', '']);
  const res = await clo(r, ['setup'], { terminal: term });
  assert.equal(res.code, 1);
  assert.match(res.out, /AppID 只能是/);
  assert.match(res.out, /没有填 AppID，向导停在这里/);
  assert.equal(configOf(r).qq.appId, '');
});

test('start, wait for READY, capture, pick a group and its owner: written like group add and owner add; no raw ID shown', async () => {
  const { root: r } = root('setup-groups', readyConfig());
  // The models locked first, so the D3 step has a settled set to file the decision under (d3Records.js).
  assert.equal((await clo(r, ['model', 'refresh'], { fetch: fakeProvider().fetch })).code, 0);
  let started = 0;
  const hooks = { start: async () => { started += 1; markReady(r); return 0; }, sleep: async () => {} };
  const term = fakeTerminal(['', 'y', 'y', seedCapture(r), '1', '测试群', '1', '', '决定', 'y']);
  const res = await clo(r, ['setup'], { terminal: term, hooks });
  assert.equal(res.code, 0, `${res.out}${res.err}`);
  assert.equal(started, 1);
  assert.match(res.out, /READY 用户名 clo-test-bot/);
  const cfg = configOf(r);
  assert.deepEqual(cfg.qq.allowedGroupIds, [GROUP_ID]);
  assert.equal(cfg.qq.groups[GROUP_ID].label, '测试群');
  assert.equal(cfg.qq.groups[GROUP_ID].interject, false);
  assert.equal(cfg.qq.groups[GROUP_ID].noticeGiven, false);
  assert.deepEqual(cfg.qq.owner.groupMember[GROUP_ID], [OWNER_ID], 'the member picked, not the other one');
  assert.equal(cfg.acks.d3, '决定', 'positive control: with the models locked, the D3 typed in setup is recorded');
  assert.equal(effectiveOf(r).mode, 'dry-run');
  assert.deepEqual(withDb(r, (s) => s.listDiscovery()), [], 'the capture is cleared');
  assert.equal(withDb(r, (s) => s.getControl('discovery_until')), null);
  for (const raw of [GROUP_ID, OWNER_ID, OTHER_MEMBER]) assert.ok(!res.out.includes(raw), `no raw ${raw} in the output`);
  assert.match(res.out, new RegExp(maskId(GROUP_ID)), 'positive control: the masked group ID is shown');
  assert.match(res.out, new RegExp(maskId(OTHER_MEMBER)));

  // Again: nothing is duplicated, and a capture of a group already added offers nothing new.
  const again = fakeTerminal(['', 'y', 'y', seedCapture(r), '', '']);
  const res2 = await clo(r, ['setup'], { terminal: again, hooks });
  assert.equal(res2.code, 0, `${res2.out}${res2.err}`);
  assert.match(res2.out, /现在的接收方组合已经记录过 D3/);
  assert.match(res2.out, /采集到的群都已经加过了/);
  assert.deepEqual(configOf(r).qq.allowedGroupIds, [GROUP_ID]);
  assert.equal(started, 2);
});

test('no READY within the wait: stops before the groups, still offers D3 and the checklist', async () => {
  const { root: r } = root('setup-noready', readyConfig());
  let slept = 0;
  const hooks = { start: async () => 0, sleep: async () => { slept += 1; } };
  const term = fakeTerminal(['', 'y', '', '']);
  const res = await clo(r, ['setup'], { terminal: term, hooks });
  assert.equal(res.code, 0, `${res.out}${res.err}`);
  assert.equal(slept, 60);
  assert.match(res.out, /2 分钟内没有等到 READY/);
  assert.doesNotMatch(res.out, /第 5 步/);
  assert.match(res.out, /模型还没锁定，D3 留到以后/);
  assert.deepEqual(configOf(r).qq.allowedGroupIds, []);
});

test('the editor: test mode only ever uses CLO_TEST_EDITOR; otherwise VISUAL, EDITOR, then PATH', () => {
  assert.equal(editorOf({ CLO_TEST_ROOT: '/x', EDITOR: 'vi' }), null);
  assert.deepEqual(editorOf({ CLO_TEST_ROOT: '/x', CLO_TEST_EDITOR: '/e.mjs' }), [process.execPath, '/e.mjs']);
  if (IS_WINDOWS) {
    assert.deepEqual(editorOf({ EDITOR: 'vi' }), ['notepad.exe']);
    return;
  }
  assert.deepEqual(editorOf({ VISUAL: 'code -w', EDITOR: 'vi' }), ['code', '-w']);
  assert.deepEqual(editorOf({ EDITOR: 'nano' }), ['nano']);
  assert.equal(editorOf({ PATH: '/nonexistent-dir' }), null);
});

// Server layout: clo install --start through stub systemctl; loginctl is asked about linger only, never told to enable it.
const SYSTEMCTL = `#!${BASH}
printf '%s\\n' "$*" >> "$CLO_TEST_ROOT/systemctl.log"
s=inactive
[ -f "$CLO_TEST_ROOT/unit-state.txt" ] && read -r s < "$CLO_TEST_ROOT/unit-state.txt"
case "$2" in
  is-active) echo "$s"; [ "$s" = active ] && exit 0; exit 3 ;;
  start) echo active > "$CLO_TEST_ROOT/unit-state.txt"; exit 0 ;;
esac
exit 0
`;
const LOGINCTL = `#!${BASH}
printf '%s\\n' "$*" >> "$CLO_TEST_ROOT/loginctl.log"
echo no
exit 0
`;
const SUDO = `#!${BASH}
printf '%s\\n' "$*" >> "$CLO_TEST_ROOT/sudo.log"
exit 0
`;

test('server layout: setup installs and starts the service, prints the linger hint, and never runs sudo or enable-linger', { skip: LINUX_ONLY }, async () => {
  const made = root('setup-server', readyConfig());
  const r = join(made.base, 'ab');
  renameSync(made.root, r);
  mkdirSync(join(r, 'bin'), { recursive: true });
  writeFileSync(join(r, 'bin', 'clo'), '#!/bin/sh\n');
  const stubs = join(made.base, 'stubs');
  const home = join(made.base, 'home');
  const xdg = join(made.base, 'xdg');
  for (const d of [stubs, home, xdg]) mkdirSync(d, { recursive: true });
  writeFileSync(join(xdg, 'bus'), '');
  for (const [name, text] of Object.entries({ systemctl: SYSTEMCTL, loginctl: LOGINCTL, sudo: SUDO })) {
    writeFileSync(join(stubs, name), text);
    chmodSync(join(stubs, name), 0o755);
  }
  const env = { CLO_TEST_LAYOUT: 'server', CLO_TEST_UID: '1000', CLO_TEST_USER: 'clo-test', PATH: stubs, HOME: home, XDG_RUNTIME_DIR: xdg };
  const log = (name) => (existsSync(join(r, `${name}.log`)) ? readFileSync(join(r, `${name}.log`), 'utf8').trim().split('\n').filter(Boolean) : []);
  const hooks = { sleep: async () => { markReady(r); } };
  const term = fakeTerminal(['', 'y', '', '', '']);
  const res = await clo(r, ['setup'], { terminal: term, env, hooks });
  assert.equal(res.code, 0, `${res.out}${res.err}`);
  assert.ok(log('systemctl').includes('--user enable clo-qq.service'));
  assert.ok(log('systemctl').includes('--user start clo-qq.service'), 'positive control: the service was started');
  assert.match(res.out, /sudo loginctl enable-linger clo-test/, 'the hint is printed');
  assert.deepEqual(log('sudo'), [], 'sudo never runs');
  assert.ok(log('loginctl').length >= 1, 'positive control: loginctl was asked');
  assert.ok(log('loginctl').every((l) => l.startsWith('show-user ')), 'only asked, never told to enable linger');
  assert.match(res.out, /READY 用户名 clo-test-bot/);
  assert.equal(configOf(r).mode, 'dry-run');
});

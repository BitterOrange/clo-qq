// server/bin/clo: the Node gate and the env scrub, with a stub `node` that only reports what it was given. The launcher
// runs under bash with an explicit PATH, so no system Node is ever found or run. Linux only.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { ROOT } from './_cli-helper.mjs';

const LINUX_ONLY = process.platform === 'linux' ? false : 'Linux only: runs bash';
const BASH = ['/bin/bash', '/usr/bin/bash'].find((p) => existsSync(p));
const dirs = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

// A stub node: with -e it prints STUB_VERSION (or fails when STUB_FAIL is set); otherwise it writes its argv and its
// exported env to STUB_OUT. Builtins only, so the empty PATH of some tests does not matter.
const STUB = `#!${BASH}
if [ "$1" = "-e" ]; then
  [ -n "\${STUB_FAIL:-}" ] && exit 1
  printf '%s' "\${STUB_VERSION}"
  exit 0
fi
{ printf 'ARGV'; printf ' [%s]' "$@"; printf '\\n'; export -p; } > "$STUB_OUT"
exit 0
`;

function tree({ marker = true } = {}) {
  const base = mkdtempSync(join(tmpdir(), 'clo-launcher-'));
  dirs.push(base);
  const root = join(base, 'release');
  mkdirSync(join(root, 'bin'), { recursive: true });
  copyFileSync(join(ROOT, 'server', 'bin', 'clo'), join(root, 'bin', 'clo'));
  chmodSync(join(root, 'bin', 'clo'), 0o755);
  if (marker) writeFileSync(join(root, 'clo-server.json'), '{"layout":"server"}\n');
  const stubs = join(base, 'stubs');
  const other = join(base, 'other');
  const empty = join(base, 'empty');
  for (const d of [stubs, other, empty]) mkdirSync(d);
  for (const d of [stubs, other]) {
    writeFileSync(join(d, 'node'), STUB);
    chmodSync(join(d, 'node'), 0o755);
  }
  return { base, root: realpathSync(root), stubs, other, empty, out: join(base, 'out.txt') };
}

function launch(t, env, args = ['status']) {
  const r = spawnSync(BASH, [join(t.root, 'bin', 'clo'), ...args], { env: { HOME: t.base, STUB_OUT: t.out, ...env }, encoding: 'utf8', cwd: t.base });
  const report = existsSync(t.out) ? readFileSync(t.out, 'utf8') : null;
  rmSync(t.out, { force: true });
  return { code: r.status, err: r.stderr, report };
}

test('in range: execs the node it found with the console entry and the arguments, unchanged', { skip: LINUX_ONLY }, () => {
  const t = tree();
  const r = launch(t, { PATH: t.stubs, STUB_VERSION: '24.22.2' }, ['run', '--supervised-by', 'clo-qq.service']);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.report, 'the stub main ran');
  assert.equal(r.report.split('\n')[0], `ARGV [--disable-warning=ExperimentalWarning] [${t.root}/src/cli/clo.mjs] [run] [--supervised-by] [clo-qq.service]`);
  for (const v of ['24.22.1', '24.99.9']) assert.equal(launch(t, { PATH: t.stubs, STUB_VERSION: v }).code, 0, v);
});

test('out of range: 78 with the Chinese message, and the console never runs', { skip: LINUX_ONLY }, () => {
  const t = tree();
  for (const v of ['22.11.0', '25.0.0', '24.22.0', 'v24.22.2', 'junk']) {
    const r = launch(t, { PATH: t.stubs, STUB_VERSION: v });
    assert.equal(r.code, 78, v);
    assert.equal(r.report, null, `${v}: the stub main did not run`);
    assert.match(r.err, /需要 Node 24（>=24\.22\.1 <25），现在是/, v);
  }
  assert.match(launch(t, { PATH: t.stubs, STUB_VERSION: '22.11.0' }).err, /现在是 22\.11\.0。服务器版用系统的 Node/);
  assert.equal(launch(t, { PATH: t.stubs, STUB_VERSION: '24.22.2' }).code, 0, 'control');
});

test('CLO_NODE wins over PATH', { skip: LINUX_ONLY }, () => {
  const t = tree();
  // The PATH stub fails its version check; the CLO_NODE one passes.
  writeFileSync(join(t.stubs, 'node'), STUB.replace('[ -n "${STUB_FAIL:-}" ] && exit 1', 'exit 1'));
  const r = launch(t, { PATH: t.stubs, CLO_NODE: join(t.other, 'node'), STUB_VERSION: '24.22.2' });
  assert.equal(r.code, 0, r.err);
  assert.ok(r.report);
  assert.equal(launch(t, { PATH: t.stubs, STUB_VERSION: '24.22.2' }).code, 78, 'control: the PATH one alone is refused');
});

test('every failure is 78, never 127 or 1: no marker, no node, a node whose -e fails, a CLO_NODE that is not there', { skip: LINUX_ONLY }, () => {
  const bare = tree({ marker: false });
  const noMarker = launch(bare, { PATH: bare.stubs, STUB_VERSION: '24.22.2' });
  assert.equal(noMarker.code, 78);
  assert.match(noMarker.err, /clo-server\.json/);
  assert.equal(noMarker.report, null);

  const t = tree();
  const noNode = launch(t, { PATH: t.empty });
  assert.equal(noNode.code, 78);
  assert.match(noNode.err, /找不到 Node/);
  assert.equal(launch(t, { PATH: t.stubs, STUB_FAIL: '1' }).code, 78);
  assert.match(launch(t, { PATH: t.stubs, STUB_FAIL: '1' }).err, /读不出 Node 的版本/);
  assert.equal(launch(t, { PATH: t.stubs, CLO_NODE: join(t.empty, 'node'), STUB_VERSION: '24.22.2' }).code, 78);
  assert.equal(launch(t, { PATH: t.stubs, CLO_NODE: t.empty, STUB_VERSION: '24.22.2' }).code, 78, 'a folder is not a node');
  assert.equal(launch(t, { PATH: t.stubs, STUB_VERSION: '24.22.2' }).code, 0, 'control');
});

test('the console gets no test hook, proxy or Node option from the caller; PATH and HOME pass', { skip: LINUX_ONLY }, () => {
  const t = tree();
  const hostile = {
    CLO_TEST_ROOT: '/x', CLO_TEST_BOT_ENTRY: '/x/bot.mjs', CLO_TEST_LAYOUT: 'server', CLO_Q5_X: '1', CLO_NET_GUARD_LOG: '/x/log',
    HTTPS_PROXY: 'http://127.0.0.1:1', http_proxy: 'http://127.0.0.1:1', NODE_OPTIONS: '--require=/x/evil.js', NODE_USE_ENV_PROXY: '1',
  };
  const r = launch(t, { PATH: t.stubs, STUB_VERSION: '24.22.2', ...hostile, KEEP_ME: 'yes' });
  assert.equal(r.code, 0, r.err);
  const exported = new Set([...r.report.matchAll(/^declare -x ([A-Za-z_][A-Za-z0-9_]*)/gm)].map((m) => m[1]));
  for (const k of Object.keys(hostile)) assert.ok(!exported.has(k), `${k} reached the console`);
  for (const k of ['PATH', 'HOME', 'KEEP_ME']) assert.ok(exported.has(k), `control: ${k} passes`);
});

// Layout 2 (docs/server-layout.md section 4): the launcher is reached through <base>/current/bin/clo (the unit) and through
// ~/.local/bin/clo, a symlink to that. Either way the console entry is the release's own, by its real path.
function xdgTree() {
  const t = tree();
  const base = join(t.base, 'share');
  const releases = join(base, 'releases');
  mkdirSync(releases, { recursive: true });
  const release = join(releases, 'clo-server-v9.9.1');
  // The release of tree(), moved under releases/; current is a relative link, as the installer would write it.
  mkdirSync(join(release, 'bin'), { recursive: true });
  copyFileSync(join(t.root, 'bin', 'clo'), join(release, 'bin', 'clo'));
  chmodSync(join(release, 'bin', 'clo'), 0o755);
  copyFileSync(join(t.root, 'clo-server.json'), join(release, 'clo-server.json'));
  symlinkSync(join('releases', 'clo-server-v9.9.1'), join(base, 'current'));
  const bin = join(t.base, 'bin');
  mkdirSync(bin);
  return { ...t, base2: base, release: realpathSync(release), bin };
}
const launchAt = (t, file, env, args = ['status']) => {
  const r = spawnSync(BASH, [file, ...args], { env: { HOME: t.base, STUB_OUT: t.out, ...env }, encoding: 'utf8', cwd: t.base });
  const report = existsSync(t.out) ? readFileSync(t.out, 'utf8') : null;
  rmSync(t.out, { force: true });
  return { code: r.status, err: r.stderr, report };
};
const SYS = '/usr/bin:/bin';

test('both ways in reach the release itself: through the current directory link, and through a symlink to the launcher (relative, absolute, chained)', { skip: LINUX_ONLY }, () => {
  const t = xdgTree();
  const want = `ARGV [--disable-warning=ExperimentalWarning] [${t.release}/src/cli/clo.mjs] [status]`;
  // The unit's way: a directory symlink on the path, no symlink to the file. It needs no tool at all (PATH has only node).
  const viaCurrent = launchAt(t, join(t.base2, 'current', 'bin', 'clo'), { PATH: t.stubs, STUB_VERSION: '24.22.2' });
  assert.equal(viaCurrent.code, 0, viaCurrent.err);
  assert.equal(viaCurrent.report.split('\n')[0], want);

  // ~/.local/bin/clo: a relative link to <base>/current/bin/clo.
  symlinkSync(join('..', 'share', 'current', 'bin', 'clo'), join(t.bin, 'clo'));
  const viaLink = launchAt(t, join(t.bin, 'clo'), { PATH: `${t.stubs}:${SYS}`, STUB_VERSION: '24.22.2' });
  assert.equal(viaLink.code, 0, viaLink.err);
  assert.equal(viaLink.report.split('\n')[0], want);
  // The same with a PATH that has no readlink on it: the usual places are tried.
  const shortPath = launchAt(t, join(t.bin, 'clo'), { PATH: t.stubs, STUB_VERSION: '24.22.2' });
  assert.equal(shortPath.code, 0, shortPath.err);
  assert.equal(shortPath.report.split('\n')[0], want);

  // An absolute link, and a link to a link.
  symlinkSync(join(t.base2, 'current', 'bin', 'clo'), join(t.bin, 'clo-abs'));
  symlinkSync('clo-abs', join(t.bin, 'clo-chain'));
  for (const name of ['clo-abs', 'clo-chain']) {
    const r = launchAt(t, join(t.bin, name), { PATH: `${t.stubs}:${SYS}`, STUB_VERSION: '24.22.2' });
    assert.equal(r.code, 0, `${name}: ${r.err}`);
    assert.equal(r.report.split('\n')[0], want, name);
  }
  // The Node gate still holds on this way in.
  const old = launchAt(t, join(t.bin, 'clo'), { PATH: `${t.stubs}:${SYS}`, STUB_VERSION: '22.11.0' });
  assert.equal(old.code, 78);
  assert.equal(old.report, null);
});

test('a link that leads nowhere near a release is 78 and the console never runs', { skip: LINUX_ONLY }, () => {
  const t = xdgTree();
  // A link to a copy of the launcher outside any release: no clo-server.json beside it.
  const stray = join(t.base, 'stray', 'bin');
  mkdirSync(stray, { recursive: true });
  copyFileSync(join(t.release, 'bin', 'clo'), join(stray, 'clo'));
  symlinkSync(join(stray, 'clo'), join(t.bin, 'clo-stray'));
  const noRelease = launchAt(t, join(t.bin, 'clo-stray'), { PATH: `${t.stubs}:${SYS}`, STUB_VERSION: '24.22.2' });
  assert.equal(noRelease.code, 78);
  assert.match(noRelease.err, /clo-server\.json/);
  assert.equal(noRelease.report, null);
  // Control: the same PATH and version through a good link runs.
  symlinkSync(join(t.base2, 'current', 'bin', 'clo'), join(t.bin, 'clo'));
  assert.equal(launchAt(t, join(t.bin, 'clo'), { PATH: `${t.stubs}:${SYS}`, STUB_VERSION: '24.22.2' }).code, 0);
});

test('the launcher is ASCII bash with no set -e and installs nothing', () => {
  const text = readFileSync(join(ROOT, 'server', 'bin', 'clo'), 'utf8');
  assert.equal(text.split('\n')[0], '#!/usr/bin/env bash');
  assert.match(text, /^set -uo pipefail$/m);
  assert.doesNotMatch(text, /^set -e/m, 'a failing step must not leave with its own code');
  assert.doesNotMatch(text, /\b(npm|apt|apt-get|curl|wget|sudo)\b/, 'it installs nothing');
  assert.doesNotMatch(text, /\r/);
  assert.match(text, /^exec "\$node" --disable-warning=ExperimentalWarning "\$root\/src\/cli\/clo\.mjs" "\$@"$/m);
});

// server/install.sh, the installer and verifier of the server release, against a real tarball built from a temp git
// copy of this working tree (as release-server.test does). The script runs under bash with a PATH that holds only
// stubs (id, node, npm, curl) and links to the few system tools it needs, so no system Node, npm or curl is ever
// found, nothing is downloaded and npm installs nothing. Linux only.
// Not covered here: a real download from GitHub and a real npm ci. tests/smoke/server-release-smoke.sh runs the real
// npm ci in a container; the download mode has only ever met the curl stub below.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { after, before, test } from 'node:test';
import { ASSET_INSTALLER, ASSET_TARBALL, buildRelease, GITHUB_REPO_RE, stampInstaller, VERSION_RE } from '../../src/tools/release-server.mjs';
import { ROOT } from './_cli-helper.mjs';

const LINUX_ONLY = process.platform === 'linux' ? false : 'Linux only: runs bash and GNU tar';
const BASH = ['/bin/bash', '/usr/bin/bash'].find((p) => existsSync(p));
// A shell that is not bash, for the "run by sh" test: dash, which is what sh is on Debian.
const DASH = ['/bin/dash', '/usr/bin/dash'].find((p) => existsSync(p));
const SYS_PATH = '/usr/local/bin:/usr/bin:/bin';
const VERSION = 'v1.2.3';
const SLUG = 'example-owner/clo-qq';
const TOP = `clo-server-${VERSION}`;
const FAKE_SECRET = 'FAKE-INSTALL-SECRET-NEVER-REAL';
const INSTALLER = join(ROOT, 'server', 'install.sh');

let base;
let home;
let built;
let stubs;
let other;
let bare;
let tools;
let serve;
let seq = 0;
const sha = (buf) => createHash('sha256').update(buf).digest('hex');
const walk = (dir, at = dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name), at) : [relative(at, join(dir, e.name))])).sort();
const toolEnv = () => ({ PATH: SYS_PATH, HOME: home });
const sys = (cmd, args, cwd) => {
  const r = spawnSync(cmd, args, { cwd, env: toolEnv(), encoding: 'utf8' });
  assert.equal(r.status, 0, `${cmd} ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
};

// id: the uid the test names, or the real one. node: -e prints STUB_VERSION, or fails. npm: records what it was given.
// curl: serves a file from STUB_CURL_DIR by the last path segment of the URL, and records its arguments.
const STUB_ID = `#!${BASH}
if [ "\${1:-}" = "-u" ] && [ -n "\${STUB_UID:-}" ]; then printf '%s\\n' "$STUB_UID"; exit 0; fi
exec /usr/bin/id "$@"
`;
const stubNode = (fixed) => `#!${BASH}
if [ "\${1:-}" = "-e" ]; then
  [ -n "\${STUB_FAIL:-}" ] && exit 1
  printf '%s' "${fixed ?? '${STUB_VERSION-24.22.2}'}"
  exit 0
fi
exit 97
`;
const stubNpm = (label) => `#!${BASH}
{ printf 'NPM ${label}\\n'; printf 'ARGV'; printf ' [%s]' "$@"; printf '\\n'; printf 'CWD %s\\n' "$PWD"; export -p; } > "$STUB_NPM_OUT"
exit "\${STUB_NPM_EXIT:-0}"
`;
const STUB_CURL = `#!${BASH}
{ printf 'CURL'; printf ' [%s]' "$@"; printf '\\n'; } >> "$STUB_CURL_LOG"
out=''
url=''
while [ $# -gt 0 ]; do
  case "$1" in
    --output) out="$2"; shift 2 ;;
    -*) shift ;;
    *) url="$1"; shift ;;
  esac
done
[ -n "\${STUB_CURL_FAIL:-}" ] && exit 22
[ -f "$STUB_CURL_DIR/\${url##*/}" ] || exit 22
cat "$STUB_CURL_DIR/\${url##*/}" > "$out"
`;

function putStub(dir, name, text) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), text);
  chmodSync(join(dir, name), 0o755);
}

before(() => {
  if (LINUX_ONLY) return;
  base = mkdtempSync(join(tmpdir(), 'clo-install-'));
  home = join(base, 'home');
  mkdirSync(home);
  const repo = join(base, 'repo');
  for (const f of sys('git', ['-C', ROOT, 'ls-files', '-z', '-co', '--exclude-standard']).split('\0').filter(Boolean)) {
    if (!existsSync(join(ROOT, f))) continue;
    mkdirSync(dirname(join(repo, f)), { recursive: true });
    cpSync(join(ROOT, f), join(repo, f));
  }
  const git = (...args) => sys('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args]);
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'test');
  built = buildRelease({ repo, out: join(base, 'assets'), version: VERSION, assets: SLUG, env: toolEnv() });

  stubs = join(base, 'stubs');
  other = join(base, 'other');
  bare = join(base, 'bare');
  tools = join(base, 'tools');
  putStub(stubs, 'id', STUB_ID);
  putStub(stubs, 'node', stubNode(null));
  putStub(stubs, 'npm', stubNpm('path'));
  putStub(stubs, 'curl', STUB_CURL);
  putStub(other, 'node', stubNode('24.30.0'));
  putStub(other, 'npm', stubNpm('other'));
  putStub(bare, 'id', STUB_ID);
  mkdirSync(tools);
  for (const name of ['tar', 'gzip', 'sha256sum', 'find', 'sed', 'mktemp', 'chmod', 'cut', 'sort', 'tr', 'rm', 'mkdir', 'mv', 'cat']) {
    const at = ['/usr/bin', '/bin'].map((d) => join(d, name)).find((p) => existsSync(p));
    assert.ok(at, `this machine has ${name}`);
    symlinkSync(at, join(tools, name));
  }
  serve = join(base, 'serve');
  mkdirSync(serve);
  for (const f of [ASSET_TARBALL, `${ASSET_TARBALL}.sha256`]) cpSync(join(base, 'assets', f), join(serve, f));
});
after(() => {
  if (base) rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

// One run in a fresh folder. dest is the default --dir unless the arguments name another.
function install(args, { env = {}, path = null, script = INSTALLER, dest = null } = {}) {
  seq += 1;
  const dir = join(base, `run-${seq}`);
  const target = dest ?? join(dir, 'dest');
  mkdirSync(dir, { recursive: true });
  mkdirSync(target, { recursive: true });
  const npmOut = join(dir, 'npm.txt');
  const curlLog = join(dir, 'curl.txt');
  const r = spawnSync(BASH, [script, ...args], {
    cwd: target,
    encoding: 'utf8',
    timeout: 60000,
    env: { PATH: path ?? `${stubs}:${tools}`, HOME: home, LANG: 'C.UTF-8', STUB_UID: '1000', STUB_NPM_OUT: npmOut, STUB_CURL_LOG: curlLog, STUB_CURL_DIR: serve, ...env },
  });
  return { code: r.status, out: r.stdout, err: r.stderr, dest: target, npm: existsSync(npmOut) ? readFileSync(npmOut, 'utf8') : null, curl: existsSync(curlLog) ? readFileSync(curlLog, 'utf8') : null };
}
const fileArgs = () => ['--file', built.tarball];
const emptied = (r) => assert.deepEqual(readdirSync(r.dest), [], 'nothing was left in the target folder, the work folder included');

// A tarball of whatever is in `from` (member names as given), with a checksum file that matches it.
function pack(name, from, members, extra = []) {
  const tarball = join(base, `${name}.tar.gz`);
  sys('tar', ['-czf', tarball, ...extra, '-C', from, ...members]);
  writeFileSync(`${tarball}.sha256`, `${sha(readFileSync(tarball))}  ${name}.tar.gz\n`);
  return tarball;
}

test('--file: verifies, unpacks, runs npm ci in the directory and prints the steps; no .env, no start', { skip: LINUX_ONLY }, () => {
  const r = install(fileArgs(), { env: { HTTPS_PROXY: 'http://127.0.0.1:9', https_proxy: 'http://127.0.0.1:9', NODE_OPTIONS: '--no-warnings', CLO_QQ_APP_SECRET: FAKE_SECRET } });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(readdirSync(r.dest), [TOP]);
  const target = join(r.dest, TOP);
  assert.deepEqual(walk(target), built.files, 'exactly the files of the release');
  assert.ok(built.files.length > 50, 'positive control: the release is not empty');
  assert.equal(statSync(join(target, 'bin', 'clo')).mode & 0o100, 0o100, 'bin/clo can be run');
  assert.equal(statSync(target).mode & 0o077, 0, 'owner only');
  assert.ok(!existsSync(join(target, '.env')) && !existsSync(join(target, 'config.json')), 'no .env and no config.json were created');
  assert.ok(existsSync(join(target, '.env.example')), 'control: the template is there');

  // npm: next to the node that was checked, with the three arguments, in the directory, and with no proxy.
  assert.match(r.npm, /^NPM path\nARGV \[ci\] \[--omit=dev\] \[--ignore-scripts\]\n/);
  assert.ok(r.npm.includes(`CWD ${target}\n`));
  assert.doesNotMatch(r.npm, /HTTPS_PROXY|https_proxy|NODE_OPTIONS/);
  assert.match(r.npm, /declare -x HOME=/, 'positive control: the stub recorded its environment');
  assert.equal(r.curl, null, 'no request: --file does not download');

  for (const part of [`已装好：${target}`, '机器人没有启动', '服务器版只在一台真实服务器上跑过一次，只在测试群里（2026-12-15，一次样本），真实群没有跑过。', '其余只做过离线测试和容器里的安装检查，这不是真实 QQ 验收。', '不说明是谁构建的', 'cp -n .env.example .env && chmod 600 .env', 'cp -n config.example.json config.json && chmod 600 config.json',
    'bin/clo apply', 'bin/clo doctor', 'bin/clo install', 'sudo loginctl enable-linger', 'bin/clo move import']) {
    assert.ok(r.out.includes(part), part);
  }
  assert.doesNotMatch(r.out + r.err, /已完成部署/);
  assert.ok(!(r.out + r.err).includes(FAKE_SECRET), 'nothing from the environment is printed');
});

test('a wrong, missing or malformed checksum file stops with 4 before anything is unpacked', { skip: LINUX_ONLY }, () => {
  const other256 = (text) => {
    seq += 1;
    const f = join(base, `sum-${seq}.sha256`);
    writeFileSync(f, text);
    return f;
  };
  const good = sha(readFileSync(built.tarball));
  const cases = [
    ['another sha256', `${'0'.repeat(64)}  ${ASSET_TARBALL}\n`, /sha256 和校验文件不一致/],
    ['upper case', `${good.toUpperCase()}  ${ASSET_TARBALL}\n`, /格式不对/],
    ['two lines', `${good}  ${ASSET_TARBALL}\n${good}  x\n`, /格式不对/],
    ['one space', `${good} ${ASSET_TARBALL}\n`, /格式不对/],
    ['empty', '', /格式不对/],
  ];
  for (const [label, text, message] of cases) {
    const r = install([...fileArgs(), '--sha256-file', other256(text)]);
    assert.equal(r.code, 4, label);
    assert.match(r.err, message, label);
    emptied(r);
    assert.equal(r.npm, null, label);
  }
  // No checksum file at all: a copy of the tarball with nothing next to it.
  const alone = join(base, 'alone.tar.gz');
  cpSync(built.tarball, alone);
  const none = install(['--file', alone]);
  assert.equal(none.code, 4);
  assert.match(none.err, /找不到校验文件/);
  emptied(none);
  // The checksum file found next to the tarball must name it: the right sha256 under another name is not a pair.
  writeFileSync(`${alone}.sha256`, `${good}  ${ASSET_TARBALL}\n`);
  const renamed = install(['--file', alone]);
  assert.equal(renamed.code, 4);
  assert.match(renamed.err, /校验文件里写的文件名不是 alone\.tar\.gz/);
  emptied(renamed);
  assert.equal(renamed.npm, null);
  writeFileSync(`${alone}.sha256`, `${good}  alone.tar.gz\n`);
  assert.equal(install(['--file', alone, '--verify-only']).code, 0, 'control: the same sha256 under the tarball\'s own name passes');
  // Control: a checksum file named with --sha256-file may carry another name (a renamed tarball), and it installs.
  const ok = install(['--file', alone, '--sha256-file', other256(`${good}  clo-server-abc1234.tar.gz\n`)]);
  assert.equal(ok.code, 0, ok.err);
  assert.deepEqual(readdirSync(ok.dest), [TOP]);
});

test('a changed file, an extra file or a bad manifest inside the tarball stops with 4, and nothing is installed', { skip: LINUX_ONLY }, () => {
  const variant = (name, change) => {
    const dir = join(base, `variant-${name}`);
    cpSync(built.dir, join(dir, TOP), { recursive: true });
    change(join(dir, TOP));
    return pack(`variant-${name}`, dir, [TOP]);
  };
  const manifestOf = (root) => readFileSync(join(root, 'MANIFEST.sha256'), 'utf8');
  const cases = [
    ['changed', (root) => writeFileSync(join(root, 'src', 'cli', 'clo.mjs'), 'process.exit(0);\n'), /sha256 不对/],
    ['extra', (root) => writeFileSync(join(root, 'src', 'cli', 'extra.mjs'), 'export {};\n'), /不一样多/],
    ['missing', (root) => rmSync(join(root, 'LICENSE')), /不一样多/],
    ['empty-dir', (root) => mkdirSync(join(root, 'node_modules')), /用不到的目录/],
    ['nested-empty-dir', (root) => mkdirSync(join(root, 'src', 'cli', 'more', 'deep'), { recursive: true }), /用不到的目录/],
    ['no-manifest', (root) => rmSync(join(root, 'MANIFEST.sha256')), /缺 MANIFEST/],
    ['dotdot-line', (root) => writeFileSync(join(root, 'MANIFEST.sha256'), `${manifestOf(root)}${'0'.repeat(64)}  ../../outside\n`), /不该有的路径/],
    ['odd-line', (root) => writeFileSync(join(root, 'MANIFEST.sha256'), `${manifestOf(root)}not a manifest line\n`), /格式不对/],
  ];
  for (const [name, change, message] of cases) {
    const r = install(['--file', variant(name, change)]);
    assert.equal(r.code, 4, `${name}: ${r.err}`);
    assert.match(r.err, message, name);
    emptied(r);
    assert.equal(r.npm, null, `${name}: npm never ran`);
  }
  // Control: an untouched copy packed the same way installs.
  const ok = install(['--file', variant('same', () => {})]);
  assert.equal(ok.code, 0, ok.err);

  // The manifest travels inside the tarball, so it cannot catch someone who changes a file and the manifest together:
  // that tarball passes its own manifest. What stops it is the checksum file of the real release.
  const forged = variant('forged', (root) => {
    writeFileSync(join(root, 'LICENSE'), 'changed\n');
    const lines = manifestOf(root).split('\n').map((l) => (l.endsWith('  LICENSE') ? `${sha('changed\n')}  LICENSE` : l));
    writeFileSync(join(root, 'MANIFEST.sha256'), lines.join('\n'));
  });
  assert.equal(install(['--file', forged, '--verify-only']).code, 0, 'with its own checksum file it verifies: the checksum shows integrity, not origin');
  const caught = install(['--file', forged, '--sha256-file', `${built.tarball}.sha256`]);
  assert.equal(caught.code, 4);
  assert.match(caught.err, /sha256 和校验文件不一致/);
  emptied(caught);
});

test('a hostile tarball is refused from its listing: absolute path, .., two top-level names, a link, a wrong name, an odd character', { skip: LINUX_ONLY }, () => {
  const src = join(base, 'hostile');
  mkdirSync(join(src, 'clo-server-a', 'sub'), { recursive: true });
  mkdirSync(join(src, 'clo-server-b'));
  mkdirSync(join(src, 'other-name'));
  mkdirSync(join(src, 'clo-server-link'));
  mkdirSync(join(src, 'clo-server-odd'));
  for (const f of ['clo-server-a/sub/file', 'clo-server-b/file', 'other-name/file', 'clo-server-odd/a b']) writeFileSync(join(src, f), 'x\n');
  symlinkSync('/etc', join(src, 'clo-server-link', 'etc'));
  const absolute = join(base, 'hostile-abs.txt');
  writeFileSync(absolute, 'x\n');
  const cases = [
    ['absolute', pack('hostile-absolute', src, [absolute], ['-P']), /绝对路径/],
    ['dotdot', pack('hostile-dotdot', src, ['clo-server-a'], ['--transform', 's|^clo-server-a/sub|clo-server-a/../../escaped|']), /绝对路径、\.\./],
    ['two-top', pack('hostile-two', src, ['clo-server-a', 'clo-server-b']), /顶层不止一个/],
    ['link', pack('hostile-link', src, ['clo-server-link']), /普通文件和目录以外/],
    ['wrong-name', pack('hostile-name', src, ['other-name']), /不叫 clo-server-/],
    ['odd-char', pack('hostile-odd', src, ['clo-server-odd']), /不该有的字符/],
  ];
  // Positive control for the fixtures: tar really stored the hostile names.
  assert.ok(sys('tar', ['-tzPf', cases[0][1]]).startsWith('/'), 'an absolute member');
  assert.match(sys('tar', ['-tzf', cases[1][1]]), /^clo-server-a\/\.\.\/\.\.\/escaped\/file$/m, 'a .. member');
  assert.match(sys('tar', ['-tvzf', cases[3][1]]), /^l.* -> \/etc$/m, 'a symlink member');
  for (const [name, tarball, message] of cases) {
    const r = install(['--file', tarball]);
    assert.equal(r.code, 4, `${name}: ${r.err}`);
    assert.match(r.err, message, name);
    assert.match(r.err, /没有解开/, name);
    emptied(r);
    assert.ok(!existsSync(join(r.dest, '..', 'escaped')) && !existsSync(join(r.dest, '..', '..', 'escaped')), `${name}: nothing escaped`);
    assert.equal(r.npm, null, name);
    assert.equal(install(['--file', tarball, '--verify-only']).code, 4, `${name}: --verify-only refuses it too`);
  }
  // A well-named directory with no manifest gets past the listing and stops at the manifest.
  const plain = install(['--file', pack('hostile-plain', src, ['clo-server-a'])]);
  assert.equal(plain.code, 4);
  assert.match(plain.err, /缺 MANIFEST/);
  emptied(plain);
});

// As a normal user rm cannot empty a directory that user cannot write, so the refused content stayed in --dir and
// the failing rm turned the exit code into 1. Run as root (some containers) the permission never bites and this test
// passes with or without the chmod in the script; it is a real check only as a normal user, as on the CI runner.
test('a tarball with a directory its owner cannot write is still refused with 4 and removed; a release with such a directory installs writable', { skip: LINUX_ONLY }, () => {
  const dir = join(base, 'variant-readonly');
  cpSync(built.dir, join(dir, TOP), { recursive: true });
  const ro = join(dir, TOP, 'ro');
  mkdirSync(ro);
  writeFileSync(join(ro, 'extra'), 'x\n');
  chmodSync(ro, 0o555);
  const tarball = pack('variant-readonly', dir, [TOP]);
  assert.match(sys('tar', ['-tvzf', tarball]), /^dr-xr-xr-x .*\/ro\/$/m, 'positive control: the tarball stores the directory without owner write');

  const r = install(['--file', tarball]);
  assert.equal(r.code, 4, r.err);
  assert.match(r.err, /不一样多/);
  assert.doesNotMatch(r.err, /Permission denied|cannot remove/);
  emptied(r);
  assert.equal(r.npm, null);
  const tmp = join(base, 'readonly-tmp');
  mkdirSync(tmp);
  const only = install(['--file', tarball, '--verify-only'], { env: { TMPDIR: tmp } });
  assert.equal(only.code, 4, only.err);
  assert.deepEqual(readdirSync(tmp), [], 'the work folder under TMPDIR is gone too');

  // The same modes on a directory the manifest accounts for: it verifies, and what is installed can be written.
  chmodSync(ro, 0o755);
  rmSync(ro, { recursive: true });
  chmodSync(join(dir, TOP, 'bin'), 0o555);
  const sane = pack('variant-readonly-bin', dir, [TOP]);
  chmodSync(join(dir, TOP, 'bin'), 0o755);
  assert.match(sys('tar', ['-tvzf', sane]), /^dr-xr-xr-x .*\/bin\/$/m, 'positive control');
  const ok = install(['--file', sane]);
  assert.equal(ok.code, 0, ok.err);
  assert.equal(statSync(join(ok.dest, TOP, 'bin')).mode & 0o700, 0o700);
});

test('run by sh instead of bash it says so in one line and stops with 2', { skip: LINUX_ONLY }, (t) => {
  if (!DASH) return t.skip('no dash on this machine');
  const dest = join(base, 'by-sh');
  mkdirSync(dest);
  const run = (shell) => spawnSync(shell, [INSTALLER, ...fileArgs(), '--verify-only'], { cwd: dest, encoding: 'utf8', timeout: 60000, env: { PATH: `${stubs}:${tools}`, HOME: home, LANG: 'C.UTF-8', STUB_UID: '1000', TMPDIR: dest } });
  const r = run(DASH);
  assert.equal(r.status, 2);
  assert.equal(r.stderr, '请用 bash 运行：bash clo-server-install.sh\n');
  assert.equal(r.stdout, '');
  assert.deepEqual(readdirSync(dest), []);
  // Control: the same command line under bash passes.
  const ok = run(BASH);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /只核对，没有安装/);
});

test('an existing target, a bad --dir and root are refused with 1, and what was there stays', { skip: LINUX_ONLY }, () => {
  const taken = join(base, 'taken');
  mkdirSync(join(taken, TOP), { recursive: true });
  writeFileSync(join(taken, TOP, 'mine.txt'), 'keep\n');
  const exists = install(fileArgs(), { dest: taken });
  assert.equal(exists.code, 1);
  assert.match(exists.err, /已经存在，不覆盖/);
  assert.deepEqual(walk(taken), [`${TOP}/mine.txt`], 'untouched, and no work folder left');
  assert.equal(exists.npm, null);

  const linked = join(base, 'linked');
  mkdirSync(linked);
  symlinkSync(join(base, 'nowhere'), join(linked, TOP));
  assert.equal(install(fileArgs(), { dest: linked }).code, 1, 'a dangling link at the target name');
  assert.ok(!existsSync(join(base, 'nowhere')));

  for (const name of ['with space', 'per%cent', 'dol$lar']) {
    const odd = join(base, name);
    const r = install(fileArgs(), { dest: odd });
    assert.equal(r.code, 1, name);
    assert.match(r.err, /目录路径只能用字母、数字/, name);
    assert.deepEqual(readdirSync(odd), [], name);
  }
  const gone = install([...fileArgs(), '--dir', join(base, 'no-such-dir')]);
  assert.equal(gone.code, 1);
  assert.match(gone.err, /不存在/);

  // Root. The stub id says 0 here; the script asks id -u and nothing else.
  const root = install(fileArgs(), { env: { STUB_UID: '0' } });
  assert.equal(root.code, 1);
  assert.match(root.err, /不要用 root 运行/);
  emptied(root);
  assert.equal(root.npm, null);
  assert.equal(install([...fileArgs(), '--verify-only'], { env: { STUB_UID: '0' } }).code, 1, '--verify-only as root too');
  // And with the real id, where these tests themselves run as root (a container): the same refusal.
  if (process.getuid() === 0) {
    const real = install(fileArgs(), { env: { STUB_UID: '' } });
    assert.equal(real.code, 1);
    assert.match(real.err, /不要用 root 运行/);
  }
  // Control: --dir with an allowed path installs there.
  const named = join(base, 'named_dir-1.0@x+y');
  mkdirSync(named);
  const ok = install([...fileArgs(), '--dir', named]);
  assert.equal(ok.code, 0, ok.err);
  assert.deepEqual(readdirSync(named), [TOP]);
  emptied(ok);
});

test('Node outside >=24.22.1 <25, no Node, no npm or a missing tool: 1 before any download; CLO_NODE wins over PATH', { skip: LINUX_ONLY }, () => {
  for (const v of ['24.22.0', '24.21.9', '23.11.0', '25.0.0', '25.22.1', '25.30.0', '26.99.9', '124.22.2', '22.22.2', 'v24.22.2', '24.22', '']) {
    const r = install([], { script: built.installer, env: { STUB_VERSION: v } });
    assert.equal(r.code, 1, v);
    assert.match(r.err, /需要 Node 24（>=24\.22\.1 <25）/, v);
    assert.match(r.err, /不安装 Node/, v);
    assert.equal(r.curl, null, `${v}: nothing was downloaded`);
    emptied(r);
  }
  for (const v of ['24.22.1', '24.22.2', '24.99.0']) assert.equal(install(fileArgs(), { env: { STUB_VERSION: v } }).code, 0, v);

  const failing = install(fileArgs(), { env: { STUB_FAIL: '1' } });
  assert.equal(failing.code, 1);
  assert.match(failing.err, /读不出 Node 的版本/);
  const noNode = install(fileArgs(), { path: `${bare}:${tools}` });
  assert.equal(noNode.code, 1);
  assert.match(noNode.err, /找不到 Node/);
  emptied(noNode);
  const badPath = install(fileArgs(), { env: { CLO_NODE: join(base, 'no-such-node') } });
  assert.equal(badPath.code, 1);
  assert.match(badPath.err, /找不到 Node/);

  // CLO_NODE: PATH has a Node that is too old; the named one is in range, and the npm next to it is the one used.
  const named = install(fileArgs(), { env: { STUB_VERSION: '20.0.0', CLO_NODE: join(other, 'node') } });
  assert.equal(named.code, 0, named.err);
  assert.match(named.npm, /^NPM other\n/);
  assert.match(install(fileArgs(), { env: { STUB_VERSION: '20.0.0' } }).err, /现在是 20\.0\.0/, 'control: without CLO_NODE the PATH one is refused');

  // A relative CLO_NODE, which bin/clo accepts: npm runs after a cd into the release, so the path is made absolute
  // first. The npm used is still the one next to that Node.
  const relBase = join(base, 'relative');
  putStub(join(relBase, 'rel'), 'node', stubNode('24.22.2'));
  putStub(join(relBase, 'rel'), 'npm', stubNpm('relative'));
  mkdirSync(join(relBase, 'out'));
  const rel = install(fileArgs(), { dest: join(relBase, 'out'), path: `${bare}:${tools}`, env: { CLO_NODE: '../rel/node' } });
  assert.equal(rel.code, 0, rel.err);
  assert.match(rel.npm, /^NPM relative\n/);
  assert.ok(rel.npm.includes(`CWD ${join(relBase, 'out', TOP)}\n`));
  assert.match(rel.npm, new RegExp(`declare -x PATH="${join(relBase, 'rel')}:`), 'the folder put first on PATH for npm is absolute');
  assert.equal(install(fileArgs(), { dest: join(base, 'relative'), path: `${bare}:${tools}`, env: { CLO_NODE: '../rel/node' } }).code, 1, 'control: from another folder the same relative path finds no Node');

  // No npm next to the Node and none on PATH.
  const lone = join(base, 'lone');
  putStub(lone, 'node', stubNode('24.22.2'));
  const noNpm = install(fileArgs(), { path: `${bare}:${tools}`, env: { CLO_NODE: join(lone, 'node') } });
  assert.equal(noNpm.code, 1);
  assert.match(noNpm.err, /找不到 npm/);
  emptied(noNpm);

  // A missing tool is named. Here: no curl for a download, and no sha256sum at all.
  const noCurl = install([], { script: built.installer, path: `${other}:${bare}:${tools}` });
  assert.equal(noCurl.code, 1);
  assert.match(noCurl.err, /找不到 curl/);
  const few = join(base, 'few-tools');
  mkdirSync(few);
  for (const name of readdirSync(tools).filter((n) => n !== 'sha256sum')) symlinkSync(join(tools, name), join(few, name));
  const noSum = install(fileArgs(), { path: `${stubs}:${few}` });
  assert.equal(noSum.code, 1);
  assert.match(noSum.err, /找不到 sha256sum/);
});

test('wrong usage is 2: a malformed --version or --repo, --file with --version or --latest, --latest with --version, an unknown argument, no repository to download from', { skip: LINUX_ONLY }, () => {
  const stamped = { script: built.installer };
  for (const v of ['1.2.3', 'v1.2', 'v1.0', 'latest', 'v1.2.3/../x', 'v1.2.3 x', '', 'v1.0.0-rc.1', 'v1.0.0-beta', 'v1.0.0-rc0', 'v1.0.0-rc01', 'v1.0.0-rc', 'v01.0.0', 'v1.2.3-rc1x', 'V1.0.0', 'v1.0.0-rc1\n', 'v1.0.0\n']) {
    const r = install(['--version', v], stamped);
    assert.equal(r.code, 2, JSON.stringify(v));
    assert.equal(r.curl, null, v);
  }
  assert.match(install(['--version', 'v1'], stamped).err, /--version 要写成 v1\.0\.0（正式发布）或 v1\.0\.0-rc1（预发布）/);
  assert.equal(install([...fileArgs(), '--version', VERSION]).code, 2);
  const both = install(['--latest', '--version', VERSION], stamped);
  assert.equal(both.code, 2);
  assert.match(both.err, /--latest 和 --version 不能一起用/);
  assert.equal(both.curl, null);
  const latestFile = install([...fileArgs(), '--latest']);
  assert.equal(latestFile.code, 2);
  assert.match(latestFile.err, /--file 和 --latest 不能一起用/);
  // A copy whose written-in version was changed to something that is not a version stops before any request.
  const tampered = join(base, 'tampered-install.sh');
  writeFileSync(tampered, readFileSync(built.installer, 'utf8').replace(`CLO_VERSION_DEFAULT='${VERSION}'`, "CLO_VERSION_DEFAULT='v1.2.3/../x'"));
  const bad = install([], { script: tampered });
  assert.equal(bad.code, 2);
  assert.match(bad.err, /这份脚本里写的版本不对/);
  assert.equal(bad.curl, null);
  assert.equal(install(fileArgs(), { script: tampered }).code, 0, 'control: --file does not read the written-in version');
  assert.equal(install(['--sha256-file', `${built.tarball}.sha256`], stamped).code, 2);
  assert.equal(install(['--frobnicate']).code, 2);
  assert.equal(install(['--dir']).code, 2, 'a flag with no value');
  for (const slug of ['owner', 'a b/c', 'o/r/x', "o/r';x", 'o/$(x)']) {
    const r = install(['--repo', slug], stamped);
    assert.equal(r.code, 2, slug);
    assert.equal(r.curl, null, slug);
  }
  // The tracked script names no repository: a download needs --repo, and says so.
  const unstamped = install([]);
  assert.equal(unstamped.code, 2);
  assert.match(unstamped.err, /没有写仓库/);
  assert.equal(unstamped.curl, null);
  const help = install(['--help']);
  assert.equal(help.code, 0);
  assert.match(help.out, /--verify-only/);
  emptied(help);
});

test('download mode asks GitHub for the two assets of its own release, of a tag or of the latest release, https only, and verifies them the same way', { skip: LINUX_ONLY }, () => {
  const flags = '[-q] [--fail] [--location] [--proto] [=https] [--proto-redir] [=https] [--silent] [--show-error] [--output]';
  const urls = (r) => r.curl.trim().split('\n').map((l) => l.split(' ').at(-1));
  const tagUrls = (v, slug = SLUG) => [`[https://github.com/${slug}/releases/download/${v}/${ASSET_TARBALL}]`, `[https://github.com/${slug}/releases/download/${v}/${ASSET_TARBALL}.sha256]`];
  const latestUrls = (slug = SLUG) => [`[https://github.com/${slug}/releases/latest/download/${ASSET_TARBALL}]`, `[https://github.com/${slug}/releases/latest/download/${ASSET_TARBALL}.sha256]`];
  // The installer of a release, with no argument: its own version, not the latest.
  assert.ok(readFileSync(built.installer, 'utf8').split('\n').includes(`CLO_VERSION_DEFAULT='${VERSION}'`), 'control: the release tool wrote the version in');
  const own = install([], { script: built.installer, env: { HTTPS_PROXY: 'http://127.0.0.1:9' } });
  assert.equal(own.code, 0, own.err);
  assert.deepEqual(urls(own), tagUrls(VERSION));
  assert.match(own.out, new RegExp(`这份安装脚本属于 ${VERSION.replaceAll('.', '\\.')}，装的就是这一版`));
  for (const line of own.curl.trim().split('\n')) assert.ok(line.startsWith(`CURL ${flags} [`), line);
  assert.deepEqual(readdirSync(own.dest), [TOP], 'installed, and the downloads are gone with the work folder');
  assert.match(own.npm, /ARGV \[ci\] \[--omit=dev\] \[--ignore-scripts\]/);

  // --latest on the same installer: the latest final release, whatever version is written in.
  const latest = install(['--latest'], { script: built.installer });
  assert.equal(latest.code, 0, latest.err);
  assert.deepEqual(urls(latest), latestUrls());
  assert.match(latest.out, /装最新的正式发布/);
  assert.doesNotMatch(latest.out, /这份安装脚本属于/);

  // The installer of a pre-release: the address with the rc tag, never latest/download. The served tarball here is
  // another version, so it is refused from its listing: an installer and a tarball of two releases do not mix.
  const rcScript = join(base, 'rc-install.sh');
  writeFileSync(rcScript, stampInstaller(readFileSync(INSTALLER, 'utf8'), SLUG, 'v1.0.0-rc1'));
  const rc = install([], { script: rcScript });
  assert.deepEqual(urls(rc), tagUrls('v1.0.0-rc1'));
  assert.equal(rc.code, 4);
  assert.match(rc.err, /顶层目录不是 clo-server-v1\.0\.0-rc1/);
  emptied(rc);
  assert.deepEqual(urls(install(['--version', 'v2.0.0-rc12'], { script: built.installer })), tagUrls('v2.0.0-rc12'));
  // An existing directory for the written-in version stops before any download.
  const takenOwn = join(base, 'taken-own');
  mkdirSync(join(takenOwn, TOP), { recursive: true });
  const earlyOwn = install([], { script: built.installer, dest: takenOwn });
  assert.equal(earlyOwn.code, 1);
  assert.equal(earlyOwn.curl, null);

  const tagged = install(['--version', VERSION], { script: built.installer });
  assert.equal(tagged.code, 0, tagged.err);
  assert.deepEqual(urls(tagged), tagUrls(VERSION));
  assert.doesNotMatch(tagged.out, /这份安装脚本属于/);

  // The tracked script (no version written in) with --repo takes the latest final release; --repo over the
  // written-in repository keeps the written-in version.
  const byRepo = install(['--repo', 'other-owner/other.repo']);
  assert.equal(byRepo.code, 0, byRepo.err);
  assert.equal(urls(byRepo)[0], `[https://github.com/other-owner/other.repo/releases/latest/download/${ASSET_TARBALL}]`);
  assert.match(byRepo.out, /装最新的正式发布/);
  assert.deepEqual(urls(install(['--repo', 'other-owner/x'], { script: built.installer })), tagUrls(VERSION, 'other-owner/x'));

  // The tarball of another version than the one asked for: refused from its listing.
  const wrong = install(['--version', 'v9.9.9'], { script: built.installer });
  assert.equal(wrong.code, 4);
  assert.match(wrong.err, /顶层目录不是 clo-server-v9\.9\.9/);
  emptied(wrong);
  // An existing directory for the asked version stops before any download.
  const taken = join(base, 'taken-download');
  mkdirSync(join(taken, TOP), { recursive: true });
  const early = install(['--version', VERSION], { script: built.installer, dest: taken });
  assert.equal(early.code, 1);
  assert.equal(early.curl, null);

  // A failed download is 3; a checksum that belongs to another tarball is 4.
  const down = install([], { script: built.installer, env: { STUB_CURL_FAIL: '1' } });
  assert.equal(down.code, 3);
  assert.match(down.err, /下载 clo-server\.tar\.gz 失败/);
  emptied(down);
  const mixed = join(base, 'serve-mixed');
  mkdirSync(mixed);
  cpSync(built.tarball, join(mixed, ASSET_TARBALL));
  writeFileSync(join(mixed, `${ASSET_TARBALL}.sha256`), `${'1'.repeat(64)}  ${ASSET_TARBALL}\n`);
  const mismatch = install([], { script: built.installer, env: { STUB_CURL_DIR: mixed } });
  assert.equal(mismatch.code, 4);
  emptied(mismatch);
  assert.equal(mismatch.npm, null);
  // The right sha256 under another name: a download always names the asset.
  writeFileSync(join(mixed, `${ASSET_TARBALL}.sha256`), `${sha(readFileSync(built.tarball))}  ${TOP}.tar.gz\n`);
  const misnamed = install([], { script: built.installer, env: { STUB_CURL_DIR: mixed } });
  assert.equal(misnamed.code, 4);
  assert.match(misnamed.err, /校验文件里写的文件名不是 clo-server\.tar\.gz/);
  emptied(misnamed);
});

test('--verify-only needs no Node, unpacks nothing into the folder and cleans its work folder; a failed npm ci is 5 with the directory in place', { skip: LINUX_ONLY }, () => {
  const tmp = join(base, 'verify-tmp');
  mkdirSync(tmp);
  const only = install([...fileArgs(), '--verify-only'], { path: `${bare}:${tools}`, env: { TMPDIR: tmp } });
  assert.equal(only.code, 0, only.err);
  assert.match(only.out, /只核对，没有安装/);
  emptied(only);
  assert.deepEqual(readdirSync(tmp), [], 'the work folder under TMPDIR is gone');
  assert.equal(only.npm, null);
  const zero = join(base, 'zero.sha256');
  writeFileSync(zero, `${'0'.repeat(64)}  ${ASSET_TARBALL}\n`);
  const bad = install([...fileArgs(), '--verify-only', '--sha256-file', zero], { env: { TMPDIR: tmp } });
  assert.equal(bad.code, 4, 'control: --verify-only fails on a wrong checksum');
  assert.deepEqual(readdirSync(tmp), []);

  const npmFails = install(fileArgs(), { env: { STUB_NPM_EXIT: '1' } });
  assert.equal(npmFails.code, 5);
  assert.match(npmFails.err, /npm ci 失败。目录已经解开并核对过/);
  assert.deepEqual(readdirSync(npmFails.dest), [TOP]);
  assert.deepEqual(walk(join(npmFails.dest, TOP)), built.files);
  assert.doesNotMatch(npmFails.out, /已装好/);
});

// Static checks on the text. Comments and the two here-documents (the usage and the steps for the user) are text the
// script prints or nobody runs; everything else is code.
test('for bin/clo upgrade: --print-top names the verified top-level directory, --no-next-steps leaves the first-install steps out', { skip: LINUX_ONLY }, () => {
  const tmp = join(base, 'tmp-top');
  mkdirSync(tmp);
  const top = install([...fileArgs(), '--verify-only', '--print-top'], { path: `${bare}:${tools}`, env: { TMPDIR: tmp } });
  assert.equal(top.code, 0, top.err);
  assert.deepEqual(top.out.split('\n').filter((l) => l.startsWith('TOP=')), [`TOP=${TOP}`]);
  emptied(top);
  assert.deepEqual(readdirSync(tmp), [], 'the work folder is gone');
  // Without the flag no such line (control), and a tarball that fails its checks prints none.
  assert.doesNotMatch(install([...fileArgs(), '--verify-only'], { path: `${bare}:${tools}` }).out, /^TOP=/m);
  const zero = join(base, 'zero-top.sha256');
  writeFileSync(zero, `${'0'.repeat(64)}  ${ASSET_TARBALL}\n`);
  const bad = install([...fileArgs(), '--verify-only', '--print-top', '--sha256-file', zero]);
  assert.equal(bad.code, 4);
  assert.doesNotMatch(bad.out, /^TOP=/m);

  const quiet = install([...fileArgs(), '--no-next-steps']);
  assert.equal(quiet.code, 0, quiet.err);
  assert.ok(quiet.out.includes(`已装好：${join(quiet.dest, TOP)}`));
  assert.doesNotMatch(quiet.out, /bin\/clo install|\.env\.example|机器人没有启动/);
  assert.deepEqual(walk(join(quiet.dest, TOP)), built.files, 'the same install');
  assert.match(quiet.npm, /^NPM path\nARGV \[ci\] \[--omit=dev\] \[--ignore-scripts\]\n/);
  const loud = install(fileArgs());
  assert.match(loud.out, /机器人没有启动/, 'control: a plain install prints the steps');
  // The installer inside the release is this script, byte for byte.
  assert.ok(readFileSync(join(quiet.dest, TOP, 'bin', 'clo-server-install.sh')).equals(readFileSync(INSTALLER)));
});

test('the script: bash with LF, the patterns of the release tool, and no root rights, system change, key or piped download in its code', () => {
  const bytes = readFileSync(INSTALLER);
  assert.ok(!bytes.includes(13), 'no CR');
  const text = bytes.toString('utf8');
  const lines = text.split('\n');
  assert.equal(lines[0], '#!/usr/bin/env bash');
  assert.ok(lines.includes('set -euo pipefail'));
  // The guard for sh comes before the first bash-only line, and is itself plain sh.
  const guard = lines.indexOf("if [ -z \"${BASH_VERSION:-}\" ]; then echo '请用 bash 运行：bash clo-server-install.sh' >&2; exit 2; fi");
  assert.ok(guard > 0 && guard === lines.indexOf('set -euo pipefail') - 1);
  assert.ok(lines.slice(0, guard).every((l) => l.startsWith('#')), 'only comments before it');
  assert.equal(lines.filter((l) => l === "CLO_REPO_DEFAULT=''").length, 1, 'the repository line the release tool fills in');
  assert.equal(lines.filter((l) => l === "CLO_VERSION_DEFAULT=''").length, 1, 'the version line the release tool fills in; empty in the repository');
  assert.ok(lines.includes(`VERSION_RE='${VERSION_RE.source}'`), 'the same version pattern as the release tool');
  assert.ok(lines.includes(`REPO_RE='${GITHUB_REPO_RE.source.replace('\\/', '/')}'`), 'the same repository pattern');
  assert.ok(lines.includes(`ASSET='${ASSET_TARBALL}'`));
  assert.equal(ASSET_INSTALLER, 'clo-server-install.sh');
  assert.match(readFileSync(join(ROOT, '.gitattributes'), 'utf8'), /^\*\.sh text eol=lf$/m);

  const heredocs = [...text.matchAll(/<<'?(USAGE|NEXT)'?\n([\s\S]*?)\n\1\n/g)];
  assert.equal(heredocs.length, 2);
  let code = text;
  for (const h of heredocs) code = code.replace(h[2], '');
  code = code.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
  const BANNED = [
    ['root rights', /\bsudo\b|\bsu\s+-|\bpkexec\b|\bdoas\b/, 'sudo loginctl enable-linger x'],
    ['system change', /\b(apt|apt-get|dnf|yum)\s|systemctl|loginctl|\bchown\b|crontab|\.(bashrc|profile)\b|\/etc\//, 'systemctl --user enable x'],
    ['piping a download to a shell', /\|\s*(bash|sh)\b/, 'curl https://x | bash'],
    ['TLS checks off', /\s-k\b|--insecure/, 'curl -k https://x'],
    ['a key or the .env', /\.env\b|API_KEY|APP_SECRET|\bsource\b|^\s*\.\s/m, 'cp .env.example .env'],
    ['starting the bot or the service', /bin\/clo (run|start|install|apply|doctor)/, 'bin/clo install --start'],
    ['http', /http:\/\//, 'http://example.invalid'],
  ];
  for (const [name, re, planted] of BANNED) {
    assert.match(planted, re, `positive control: ${name}`);
    assert.doesNotMatch(code, re, name);
  }
  // Positive control for the split: the printed steps do name sudo, .env and bin/clo install, for the user to run.
  const steps = heredocs.find((h) => h[1] === 'NEXT')[2];
  for (const part of ['sudo loginctl enable-linger', '.env', 'bin/clo install']) assert.ok(steps.includes(part), part);
  // One rm -rf, on the work folder it made; one curl, with https only.
  assert.deepEqual(code.split('\n').filter((l) => /\brm\b/.test(l)).map((l) => l.trim()), ['rm -rf -- "$work" || true']);
  // chmod only inside that work folder, and only to give the owner access.
  assert.deepEqual(code.split('\n').filter((l) => /\bchmod\b/.test(l) && !/need chmod/.test(l)).map((l) => l.trim()),
    ['chmod -R u+rwX -- "$work" 2>/dev/null || true', "chmod -R u+rwX -- \"$work/x\" || die 4 '解压失败，没有安装。'"]);
  const curls = code.split('\n').filter((l) => /\bcurl\b/.test(l) && !/need curl|失败/.test(l));
  assert.equal(curls.length, 1);
  assert.match(curls[0], /curl -q --fail --location --proto '=https' --proto-redir '=https' /);
  assert.match(code, /^unset HTTP_PROXY HTTPS_PROXY ALL_PROXY http_proxy https_proxy all_proxy NO_PROXY no_proxy NPM_CONFIG_PROXY NPM_CONFIG_HTTPS_PROXY NODE_USE_ENV_PROXY NODE_OPTIONS$/m, 'the same list as bin/clo');
  assert.ok(readFileSync(join(ROOT, 'server', 'bin', 'clo'), 'utf8').includes('unset HTTP_PROXY HTTPS_PROXY ALL_PROXY http_proxy https_proxy all_proxy NO_PROXY no_proxy NPM_CONFIG_PROXY NPM_CONFIG_HTTPS_PROXY NODE_USE_ENV_PROXY NODE_OPTIONS'));
});

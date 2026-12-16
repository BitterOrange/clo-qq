// server/install.sh, the installer and verifier of the server release, in its two forms (the first install of server
// layout 2, docs/server-layout.md section 3a, and --unpack-only), against a real tarball built from a temp git
// copy of this working tree (as release-server.test does). Every run gets a home directory of its own under a temp
// folder, so nothing is installed under the home of whoever runs the tests. The script runs under bash with a PATH that holds only
// stubs (id, node, npm, curl) and links to the few system tools it needs, so no system Node, npm or curl is ever
// found, nothing is downloaded and npm installs nothing. Linux only.
// Not covered here: a real download from GitHub and a real npm ci. tests/smoke/server-release-smoke.sh runs the real
// npm ci in a container; the download mode has only ever met the curl stub below.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { after, before, test } from 'node:test';
import { BASE_MARKER, BASE_MARKER_TEXT, CURRENT_LINK, LAYOUT_XDG, RELEASES_DIR, resolvePaths, xdgDirsOf } from '../../src/clo-plugin/lib/core/config.js';
import { ASSET_INSTALLER, ASSET_TARBALL, buildRelease, GITHUB_REPO_RE, stampInstaller, VERSION_RE } from '../../src/tools/release-server.mjs';
import { NODE, ROOT } from './_cli-helper.mjs';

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
  // realpath: the installer and the program both work with the real location of the home directory.
  base = realpathSync(mkdtempSync(join(tmpdir(), 'clo-install-')));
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
  for (const name of ['tar', 'gzip', 'sha256sum', 'find', 'sed', 'mktemp', 'chmod', 'cut', 'sort', 'tr', 'rm', 'mkdir', 'mv', 'cat', 'ln', 'readlink', 'rmdir']) {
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


// One run with a home directory of its own (or the one given, to run twice in one home). The first-install form
// installs under that home; the paths it must make are returned so a test never builds them a second way.
function install(args, { env = {}, path = null, script = INSTALLER, home: given = null, cwd = null } = {}) {
  seq += 1;
  const dir = join(base, `run-${seq}`);
  const runHome = given ?? join(dir, 'home');
  mkdirSync(dir, { recursive: true });
  if (!given) mkdirSync(runHome);
  const npmOut = join(dir, 'npm.txt');
  const curlLog = join(dir, 'curl.txt');
  const r = spawnSync(BASH, [script, ...args], {
    cwd: cwd ?? dir,
    encoding: 'utf8',
    timeout: 60000,
    env: { PATH: path ?? `${stubs}:${tools}`, HOME: runHome, LANG: 'C.UTF-8', STUB_UID: '1000', STUB_NPM_OUT: npmOut, STUB_CURL_LOG: curlLog, STUB_CURL_DIR: serve, ...env },
  });
  const b = join(runHome, '.local', 'share', 'clo-qq');
  return {
    code: r.status, out: r.stdout, err: r.stderr, dir, home: runHome, base: b, releases: join(b, 'releases'), target: join(b, 'releases', TOP), current: join(b, 'current'),
    configDir: join(runHome, '.config', 'clo-qq'), stateDir: join(runHome, '.local', 'state', 'clo-qq'), binLink: join(runHome, '.local', 'bin', 'clo'),
    npm: existsSync(npmOut) ? readFileSync(npmOut, 'utf8') : null, curl: existsSync(curlLog) ? readFileSync(curlLog, 'utf8') : null,
  };
}
// The unpack-only form into a fresh folder (or the one given). The home it runs with must stay as it was.
function unpack(args, { dest: given = null, ...opts } = {}) {
  seq += 1;
  const dest = given ?? join(base, `dest-${seq}`);
  mkdirSync(dest, { recursive: true });
  const r = install(['--unpack-only', '--dir', dest, ...args], opts);
  return { ...r, dest, target: join(dest, TOP) };
}
const fileArgs = () => ['--file', built.tarball];
// Every entry under a directory, links and directories included, as paths relative to it.
const entries = (dir, at = dir) => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).flatMap((e) => [relative(at, join(dir, e.name)), ...(e.isDirectory() ? entries(join(dir, e.name), at) : [])]) : []).sort();
const filesUnder = (dir) => entries(dir).filter((p) => !lstatSync(join(dir, p)).isDirectory());
// A first install that was refused or failed a check left nothing: no file anywhere under the home, and none of the
// three directories of the layout. (The empty ~/.local/share that mkdir -p made on the way may stay.)
const emptied = (r) => {
  assert.deepEqual(filesUnder(r.home), [], 'no file or link was left under the home directory, the work folder included');
  for (const d of [r.base, r.configDir, r.stateDir]) assert.equal(existsSync(d), false, `${relative(r.home, d)} was not left behind`);
};
const mode = (p) => statSync(p).mode & 0o777;

// A tarball of whatever is in `from` (member names as given), with a checksum file that matches it.
function pack(name, from, members, extra = []) {
  const tarball = join(base, `${name}.tar.gz`);
  sys('tar', ['-czf', tarball, ...extra, '-C', from, ...members]);
  writeFileSync(`${tarball}.sha256`, `${sha(readFileSync(tarball))}  ${name}.tar.gz\n`);
  return tarball;
}
// What a complete first install is, section 2 of docs/server-layout.md.
function assertInstalled(r) {
  assert.deepEqual(readdirSync(r.base).sort(), ['clo-base.json', 'current', 'releases'], 'the base: marker, current, releases; no previous before an upgrade');
  assert.equal(readFileSync(join(r.base, BASE_MARKER), 'utf8'), BASE_MARKER_TEXT, 'the marker the program reads');
  assert.ok(lstatSync(r.current).isSymbolicLink());
  assert.equal(readlinkSync(r.current), `${RELEASES_DIR}/${TOP}`, 'current is a relative link into releases/');
  assert.deepEqual(readdirSync(r.releases), [TOP], 'one release, and no work folder');
  assert.deepEqual(walk(r.target), built.files, 'exactly the files of the release');
  for (const d of [r.base, r.releases, r.target, r.configDir, r.stateDir]) assert.equal(mode(d), 0o700, `${relative(r.home, d)} is owner only`);
  assert.equal(mode(join(r.base, BASE_MARKER)) & 0o077, 0, 'the marker is owner only');
  assert.deepEqual(readdirSync(r.configDir), [], 'the configuration directory is empty: no .env and no config.json were created');
  assert.deepEqual(readdirSync(r.stateDir), [], 'the state directory is empty');
}

test('first install from --file: the tree of the layout with its modes, npm ci in the release, the clo link, the steps; no .env, no start', { skip: LINUX_ONLY }, () => {
  const r = install(fileArgs(), { env: { HTTPS_PROXY: 'http://127.0.0.1:9', https_proxy: 'http://127.0.0.1:9', NODE_OPTIONS: '--no-warnings', CLO_QQ_APP_SECRET: FAKE_SECRET } });
  assert.equal(r.code, 0, r.err);
  assertInstalled(r);
  assert.ok(built.files.length > 50, 'positive control: the release is not empty');
  assert.deepEqual(readdirSync(r.home).sort(), ['.config', '.local']);
  assert.deepEqual(readdirSync(join(r.home, '.local')).sort(), ['bin', 'share', 'state']);
  assert.equal(statSync(join(r.target, 'bin', 'clo')).mode & 0o100, 0o100, 'bin/clo can be run');
  assert.ok(existsSync(join(r.target, '.env.example')), 'control: the template is there');
  const stray = filesUnder(r.home).filter((p) => /(^|\/)(\.env|config\.json)$/.test(p));
  assert.deepEqual(stray, [], 'no .env and no config.json anywhere');
  // ~/.local/bin/clo goes through current, so it never changes at an upgrade.
  assert.ok(lstatSync(r.binLink).isSymbolicLink());
  assert.equal(readlinkSync(r.binLink), join(r.base, 'current', 'bin', 'clo'));
  assert.equal(realpathSync(r.binLink), join(r.target, 'bin', 'clo'));
  // The program reads what the installer wrote as its xdg layout, with the same three locations.
  const paths = resolvePaths({ HOME: r.home }, { repoRoot: r.target });
  assert.equal(paths.layoutKind, LAYOUT_XDG);
  assert.deepEqual([paths.base, paths.configDir, paths.stateDir, paths.unitRoot], [r.base, r.configDir, r.stateDir, r.current]);

  // npm: next to the node that was checked, with the three arguments, in the release directory, and with no proxy.
  assert.match(r.npm, /^NPM path\nARGV \[ci\] \[--omit=dev\] \[--ignore-scripts\]\n/);
  assert.ok(r.npm.includes(`CWD ${r.target}\n`));
  assert.doesNotMatch(r.npm, /HTTPS_PROXY|https_proxy|NODE_OPTIONS/);
  assert.match(r.npm, /declare -x HOME=/, 'positive control: the stub recorded its environment');
  assert.equal(r.curl, null, 'no request: --file does not download');

  for (const part of [`已装好：${r.target}`, `程序：${r.base}`, `配置：${r.configDir}`, `状态：${r.stateDir}`, `已建链接：${r.binLink} -> ${join(r.base, 'current', 'bin', 'clo')}`, '机器人没有启动',
    '服务器版只在一台真实服务器上跑过一次，只在测试群里（2026-12-15，一次样本），真实群没有跑过。', '现在这种布局只做过离线测试和容器里的安装检查', '没有在真实服务器上跑过。这不是真实 QQ 验收。', '不说明是谁构建的',
    'cp -n ~/.local/share/clo-qq/current/.env.example ~/.config/clo-qq/.env && chmod 600 ~/.config/clo-qq/.env',
    'cp -n ~/.local/share/clo-qq/current/config.example.json ~/.config/clo-qq/config.json && chmod 600 ~/.config/clo-qq/config.json',
    '下面写的 clo 就是 ~/.local/bin/clo；~/.local/bin 不在 PATH 里时（command -v clo 没有输出），\n把 clo 换成 ~/.local/share/clo-qq/current/bin/clo', '这个脚本不改任何 shell 配置', '  3. clo apply\n', '  4. clo doctor\n', '  5. clo install ', 'sudo loginctl enable-linger', 'clo move import <包目录>', '以后升级用 clo upgrade']) {
    assert.ok(r.out.includes(part), part);
  }
  assert.doesNotMatch(r.out + r.err, /已完成部署|已验证|cd clo-server|bin\/clo upgrade --rollback/);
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
  assertInstalled(ok);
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
    const tarball = variant(name, change);
    const r = install(['--file', tarball]);
    assert.equal(r.code, 4, `${name}: ${r.err}`);
    assert.match(r.err, message, name);
    emptied(r);
    assert.equal(r.npm, null, `${name}: npm never ran`);
    // The unpack-only form runs the same checks and leaves its folder empty.
    const u = unpack(['--file', tarball]);
    assert.equal(u.code, 4, `${name}, --unpack-only: ${u.err}`);
    assert.deepEqual(readdirSync(u.dest), [], name);
  }
  // Control: an untouched copy packed the same way installs.
  const ok = install(['--file', variant('same', () => {})]);
  assert.equal(ok.code, 0, ok.err);
  assertInstalled(ok);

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
    assert.ok(!entries(r.dir).some((p) => p.includes('escaped')), `${name}: nothing escaped`);
    assert.equal(r.npm, null, name);
    assert.equal(install(['--file', tarball, '--verify-only']).code, 4, `${name}: --verify-only refuses it too`);
    const u = unpack(['--file', tarball]);
    assert.equal(u.code, 4, `${name}: --unpack-only refuses it too`);
    assert.deepEqual(readdirSync(u.dest), [], name);
  }
  // A well-named directory with no manifest gets past the listing and stops at the manifest.
  const plain = install(['--file', pack('hostile-plain', src, ['clo-server-a'])]);
  assert.equal(plain.code, 4);
  assert.match(plain.err, /缺 MANIFEST/);
  emptied(plain);
});

// As a normal user rm cannot empty a directory that user cannot write, so the refused content stayed behind and the
// failing rm turned the exit code into 1. Run as root (some containers) the permission never bites and this test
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
  assert.equal(statSync(join(ok.target, 'bin')).mode & 0o700, 0o700);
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

test('one install per user: a second install is refused with 1 and names clo upgrade; root, no HOME and an odd home path are refused, and nothing is created', { skip: LINUX_ONLY }, () => {
  const first = install(fileArgs());
  assert.equal(first.code, 0, first.err);
  const before = entries(first.home);
  const linkBefore = readlinkSync(first.current);
  const again = install(fileArgs(), { home: first.home });
  assert.equal(again.code, 1);
  assert.match(again.err, /这个用户已经装过了/);
  assert.match(again.err, /升级用 clo upgrade/);
  assert.equal(again.npm, null, 'npm did not run again');
  assert.deepEqual(entries(first.home), before, 'the install is as it was, and no work folder was left');
  assert.equal(readlinkSync(first.current), linkBefore);
  // The same for the installer of another version (a download would be the first thing it does: none is made).
  const later = join(base, 'later-install.sh');
  writeFileSync(later, stampInstaller(readFileSync(INSTALLER, 'utf8'), SLUG, 'v9.9.9'));
  const other = install([], { home: first.home, script: later });
  assert.equal(other.code, 1);
  assert.match(other.err, /这个用户已经装过了/);
  assert.equal(other.curl, null);
  // A current link that points nowhere is still an install as far as this script goes: it does not replace it.
  const dangling = join(base, 'home-dangling');
  mkdirSync(join(dangling, '.local', 'share', 'clo-qq'), { recursive: true });
  symlinkSync('releases/clo-server-v0.0.1', join(dangling, '.local', 'share', 'clo-qq', 'current'));
  const d = install(fileArgs(), { home: dangling });
  assert.equal(d.code, 1);
  assert.match(d.err, /这个用户已经装过了/);
  assert.deepEqual(entries(dangling), ['.local', '.local/share', '.local/share/clo-qq', '.local/share/clo-qq/current']);
  // --verify-only and --unpack-only make no install, so an installed home does not stop them (clo upgrade runs both).
  assert.equal(install([...fileArgs(), '--verify-only'], { home: first.home }).code, 0);
  const side = unpack(fileArgs(), { home: first.home });
  assert.equal(side.code, 0, side.err);
  assert.deepEqual(entries(first.home), before, 'and they leave it as it was');

  // No HOME, a relative one, one that does not exist: nowhere to install to.
  for (const [label, value] of [['empty', ''], ['relative', 'home'], ['missing', join(base, 'no-such-home')]]) {
    const r = install(fileArgs(), { env: { HOME: value } });
    assert.equal(r.code, 1, label);
    assert.match(r.err, /不知道装到哪里/, label);
    assert.equal(r.npm, null, label);
    assert.deepEqual(entries(r.dir), ['home'], `${label}: nothing was created, in the working directory either`);
  }
  assert.equal(existsSync(join(base, 'no-such-home')), false);
  for (const name of ['with space', 'per%cent', 'dol$lar']) {
    const odd = join(base, name);
    mkdirSync(odd);
    const r = install(fileArgs(), { home: odd });
    assert.equal(r.code, 1, name);
    assert.match(r.err, /主目录的路径只能用字母、数字/, name);
    assert.deepEqual(readdirSync(odd), [], name);
  }

  // Root. The stub id says 0 here; the script asks id -u and nothing else.
  const root = install(fileArgs(), { env: { STUB_UID: '0' } });
  assert.equal(root.code, 1);
  assert.match(root.err, /不要用 root 运行/);
  emptied(root);
  assert.equal(root.npm, null);
  assert.equal(install([...fileArgs(), '--verify-only'], { env: { STUB_UID: '0' } }).code, 1, '--verify-only as root too');
  assert.equal(unpack(fileArgs(), { env: { STUB_UID: '0' } }).code, 1, '--unpack-only as root too');
  // And with the real id, where these tests themselves run as root (a container): the same refusal.
  if (process.getuid() === 0) {
    const real = install(fileArgs(), { env: { STUB_UID: '' } });
    assert.equal(real.code, 1);
    assert.match(real.err, /不要用 root 运行/);
  }
  // Control: a home with every allowed character installs.
  const named = join(base, 'named_dir-1.0@x+y');
  mkdirSync(named);
  const ok = install(fileArgs(), { home: named });
  assert.equal(ok.code, 0, ok.err);
  assertInstalled(ok);
});

test('an XDG_DATA_HOME, XDG_CONFIG_HOME or XDG_STATE_HOME set elsewhere is refused with 1 and never followed; set to the default it installs', { skip: LINUX_ONLY }, () => {
  for (const name of ['XDG_DATA_HOME', 'XDG_CONFIG_HOME', 'XDG_STATE_HOME']) {
    seq += 1;
    const elsewhere = join(base, `xdg-elsewhere-${seq}`);
    mkdirSync(elsewhere);
    const r = install(fileArgs(), { env: { [name]: elsewhere } });
    assert.equal(r.code, 1, name);
    assert.ok(r.err.includes(`这个 shell 设了 ${name}，指向默认位置以外的目录`), name);
    assert.ok(r.err.includes(`先 unset ${name} 再运行`), name);
    assert.ok(r.err.includes('~/.local/share/clo-qq、~/.config/clo-qq、~/.local/state/clo-qq'), name);
    emptied(r);
    assert.deepEqual(readdirSync(elsewhere), [], `${name}: nothing went where the variable points`);
    assert.equal(r.npm, null, name);
    // The unpack-only form makes none of the three directories, so the variable is not its business.
    const u = unpack(fileArgs(), { env: { [name]: elsewhere } });
    assert.equal(u.code, 0, `${name}: ${u.err}`);
    assert.deepEqual(readdirSync(elsewhere), []);
  }
  const two = install(fileArgs(), { env: { XDG_DATA_HOME: '/srv/data', XDG_STATE_HOME: '/srv/state' } });
  assert.equal(two.code, 1);
  assert.ok(two.err.includes('设了 XDG_DATA_HOME XDG_STATE_HOME，') && two.err.includes('先 unset XDG_DATA_HOME XDG_STATE_HOME 再运行'), two.err);
  // Control: the three set to their defaults (one with a trailing slash) are the same directories, and it installs.
  seq += 1;
  const h = join(base, `xdg-default-${seq}`);
  mkdirSync(h);
  const ok = install(fileArgs(), { home: h, env: { XDG_DATA_HOME: join(h, '.local', 'share'), XDG_CONFIG_HOME: `${join(h, '.config')}/`, XDG_STATE_HOME: join(h, '.local', 'state') } });
  assert.equal(ok.code, 0, ok.err);
  assertInstalled(ok);
});

test('a failure after the release is unpacked leaves that directory and no current; the next run refuses the directory and deletes nothing', { skip: LINUX_ONLY }, () => {
  const failed = install(fileArgs(), { env: { STUB_NPM_EXIT: '1' } });
  assert.equal(failed.code, 5);
  assert.match(failed.err, /npm ci 失败，安装没有完成（没有建 current，clo 还不能用）/);
  assert.match(failed.err, /自己删掉这一个目录，再重新运行这个脚本/);
  assert.doesNotMatch(failed.out, /已装好/);
  assert.deepEqual(readdirSync(failed.releases), [TOP], 'the verified release is in place, the work folder is gone');
  assert.deepEqual(walk(failed.target), built.files);
  assert.deepEqual(readdirSync(failed.base), ['releases'], 'no current and no marker: the program cannot run from here');
  assert.equal(existsSync(failed.binLink), false, 'no clo link');
  // The program agrees that this is not an install it may run in: no marker, so not the xdg layout.
  assert.equal(resolvePaths({ HOME: failed.home }, { repoRoot: failed.target }).layoutKind, 'plain');

  writeFileSync(join(failed.target, 'mine.txt'), 'keep\n');
  for (const args of [fileArgs(), []]) {
    const again = install(args, { home: failed.home, script: built.installer });
    assert.equal(again.code, 1);
    assert.ok(again.err.includes(`${failed.target} 已经存在，不覆盖：它是上一次没有装完留下的（没有 current），这个脚本不删它。`), again.err);
    assert.match(again.err, /自己删掉这一个目录，再运行这个脚本/);
    assert.equal(again.npm, null);
    assert.equal(readFileSync(join(failed.target, 'mine.txt'), 'utf8'), 'keep\n', 'what was there stays');
    assert.deepEqual(readdirSync(failed.releases), [TOP], 'no work folder left');
    assert.deepEqual(readdirSync(failed.base), ['releases']);
    // The written-in version is known before any request, so the download form stops without one.
    if (args.length === 0) assert.equal(again.curl, null);
  }
  // Control: with that one directory deleted by the user, the same command installs.
  rmSync(failed.target, { recursive: true });
  const ok = install(fileArgs(), { home: failed.home });
  assert.equal(ok.code, 0, ok.err);
  assertInstalled(ok);

  // Something that is not a directory where one of the four directories goes, or a marker this script did not write:
  // refused before anything is unpacked, and left as it was.
  for (const [label, rel] of [['config', ['.config', 'clo-qq']], ['state', ['.local', 'state', 'clo-qq']], ['base', ['.local', 'share', 'clo-qq']], ['releases', ['.local', 'share', 'clo-qq', 'releases']]]) {
    seq += 1;
    const h = join(base, `blocked-${seq}`);
    mkdirSync(join(h, ...rel.slice(0, -1)), { recursive: true });
    writeFileSync(join(h, ...rel), 'mine\n');
    const r = install(fileArgs(), { home: h });
    assert.equal(r.code, 1, label);
    assert.match(r.err, /已经存在，但不是目录，不动它/, label);
    assert.equal(readFileSync(join(h, ...rel), 'utf8'), 'mine\n', label);
    assert.deepEqual(filesUnder(h), [rel.join('/')], `${label}: nothing else was created`);
    assert.equal(r.npm, null, label);
  }
  seq += 1;
  const marked = join(base, `marked-${seq}`);
  mkdirSync(join(marked, '.local', 'share', 'clo-qq'), { recursive: true });
  writeFileSync(join(marked, '.local', 'share', 'clo-qq', BASE_MARKER), '{"layout":"other"}\n');
  const foreign = install(fileArgs(), { home: marked });
  assert.equal(foreign.code, 1);
  assert.match(foreign.err, /clo-base\.json 已经存在，内容不是这个脚本写的，不覆盖/);
  assert.equal(readFileSync(join(marked, '.local', 'share', 'clo-qq', BASE_MARKER), 'utf8'), '{"layout":"other"}\n');
  assert.deepEqual(filesUnder(marked), ['.local/share/clo-qq/clo-base.json']);
  // Control: the marker of this layout (a run that stopped right after writing it) does not stop the install, and a
  // configuration directory the user already made, with a file in it, is kept as it is.
  writeFileSync(join(marked, '.local', 'share', 'clo-qq', BASE_MARKER), BASE_MARKER_TEXT);
  mkdirSync(join(marked, '.config', 'clo-qq'), { recursive: true, mode: 0o700 });
  writeFileSync(join(marked, '.config', 'clo-qq', 'note.txt'), 'mine\n');
  const own = install(fileArgs(), { home: marked });
  assert.equal(own.code, 0, own.err);
  assert.equal(readlinkSync(own.current), `releases/${TOP}`);
  assert.deepEqual(readdirSync(own.configDir), ['note.txt']);
});

test('~/.local/bin/clo: made when the name is free, replaced when it is a link into this base, left alone when it is anything else', { skip: LINUX_ONLY }, () => {
  const prepared = (label, prepare) => {
    seq += 1;
    const h = join(base, `binlink-${label}-${seq}`);
    mkdirSync(join(h, '.local', 'bin'), { recursive: true });
    prepare(join(h, '.local', 'bin', 'clo'), h);
    return install(fileArgs(), { home: h });
  };
  const want = (r) => join(r.base, 'current', 'bin', 'clo');
  // Free: made (the first test shows the same with no ~/.local/bin at all).
  const free = prepared('free', () => {});
  assert.equal(free.code, 0, free.err);
  assert.equal(readlinkSync(free.binLink), want(free));
  assert.ok(free.out.includes(`已建链接：${free.binLink} -> ${want(free)}`));
  assert.ok(free.out.includes('下面写的 clo 就是 ~/.local/bin/clo；'), 'the steps say which clo they mean');

  // A link into this base, left by an earlier install: relative or absolute, dangling until current exists again.
  for (const [label, target] of [['relative', () => '../share/clo-qq/current/bin/clo'], ['absolute', (h) => join(h, '.local', 'share', 'clo-qq', 'current', 'bin', 'clo')], ['old-release', (h) => join(h, '.local', 'share', 'clo-qq', 'releases', 'clo-server-v0.0.1', 'bin', 'clo')]]) {
    const r = prepared(label, (link, h) => symlinkSync(target(h), link));
    assert.equal(r.code, 0, `${label}: ${r.err}`);
    assert.equal(readlinkSync(r.binLink), want(r), label);
    assert.equal(realpathSync(r.binLink), join(r.target, 'bin', 'clo'), label);
    assert.ok(r.out.includes(`已换掉指向这里的旧链接：${r.binLink} -> ${want(r)}`), label);
    assert.deepEqual(readdirSync(join(r.home, '.local', 'bin')), ['clo'], `${label}: no temporary link left`);
  }

  // Anything else is the user's: a file, a directory, a link to somewhere else (another program called clo, or the
  // clo of another home). The install itself is complete, and the text gives the full path instead.
  const elsewhere = join(base, 'another-clo');
  writeFileSync(elsewhere, '#!/bin/sh\n');
  const otherBase = join(base, 'other-home', '.local', 'share', 'clo-qq', 'current', 'bin');
  mkdirSync(otherBase, { recursive: true });
  writeFileSync(join(otherBase, 'clo'), '#!/bin/sh\n');
  const cases = [
    ['file', (link) => writeFileSync(link, 'mine\n'), (r) => assert.equal(readFileSync(r.binLink, 'utf8'), 'mine\n')],
    ['directory', (link) => mkdirSync(link), (r) => assert.deepEqual(readdirSync(r.binLink), [])],
    ['link-elsewhere', (link) => symlinkSync(elsewhere, link), (r) => assert.equal(readlinkSync(r.binLink), elsewhere)],
    ['link-other-base', (link) => symlinkSync(join(otherBase, 'clo'), link), (r) => assert.equal(readlinkSync(r.binLink), join(otherBase, 'clo'))],
    ['dangling-elsewhere', (link) => symlinkSync(join(base, 'gone', 'clo'), link), (r) => assert.equal(readlinkSync(r.binLink), join(base, 'gone', 'clo'))],
  ];
  for (const [label, prepare, unchanged] of cases) {
    const r = prepared(label, prepare);
    assert.equal(r.code, 0, `${label}: ${r.err}`);
    unchanged(r);
    assert.ok(r.out.includes(`${r.binLink} 已经有别的东西，没有动它。运行可洛用完整路径：${want(r)}`), label);
    // The steps must not send the user to somebody else's clo.
    assert.ok(r.out.includes('这台机器上的 ~/.local/bin/clo 不是这次装的可洛，所以下面写的 clo 都要\n把 clo 换成 ~/.local/share/clo-qq/current/bin/clo'), label);
    assert.doesNotMatch(r.out, /下面写的 clo 就是 ~\/\.local\/bin\/clo/, label);
    assert.doesNotMatch(r.out, /已建链接|已换掉/, label);
    assert.equal(readlinkSync(r.current), `releases/${TOP}`, `${label}: the install is complete all the same`);
    assert.equal(existsSync(want(r)), true, label);
  }
  // ~/.local/bin cannot be made (a file is in its place): the install is complete, and the text says the link is not.
  seq += 1;
  const h = join(base, `binlink-nodir-${seq}`);
  mkdirSync(join(h, '.local'), { recursive: true });
  writeFileSync(join(h, '.local', 'bin'), 'mine\n');
  const nodir = install(fileArgs(), { home: h });
  assert.equal(nodir.code, 0, nodir.err);
  assert.ok(nodir.out.includes(`没能建 ${nodir.binLink}（安装本身已经完成）。运行可洛用完整路径：${want(nodir)}`));
  assert.ok(nodir.out.includes('~/.local/bin/clo 没有建成，所以下面写的 clo 都要\n把 clo 换成 ~/.local/share/clo-qq/current/bin/clo'));
  assert.equal(readFileSync(join(h, '.local', 'bin'), 'utf8'), 'mine\n');
  assert.equal(readlinkSync(nodir.current), `releases/${TOP}`);
});

test('--unpack-only --dir: one verified release directory with npm ci in it and nothing else; --dir without it is wrong usage', { skip: LINUX_ONLY }, () => {
  const r = unpack(fileArgs());
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(readdirSync(r.dest), [TOP], 'the release directory and nothing else: no marker, no current');
  assert.deepEqual(walk(r.target), built.files);
  assert.equal(mode(r.target), 0o700);
  assert.deepEqual(entries(r.home), [], 'nothing under the home directory: no base, no configuration or state directory, no clo link');
  assert.ok(r.npm.includes(`CWD ${r.target}\n`));
  assert.match(r.npm, /ARGV \[ci\] \[--omit=dev\] \[--ignore-scripts\]/);
  assert.ok(r.out.includes(`已装好：${r.target}`) && r.out.includes('只解开了这一个目录（--unpack-only）'));
  assert.doesNotMatch(r.out, /clo apply|\.env\.example|已建链接/);
  // Positive control for "nothing under the home": the first-install form with the same tarball does make them.
  const full = install(fileArgs());
  assert.ok(entries(full.home).length > 5 && existsSync(full.current));

  // An existing target (a dangling link too), a bad --dir: 1, and what was there stays.
  const taken = join(base, 'taken');
  mkdirSync(join(taken, TOP), { recursive: true });
  writeFileSync(join(taken, TOP, 'mine.txt'), 'keep\n');
  const exists = unpack(fileArgs(), { dest: taken });
  assert.equal(exists.code, 1);
  assert.ok(exists.err.includes(`${join(taken, TOP)} 已经存在，不覆盖。`));
  assert.doesNotMatch(exists.err, /没有装完/);
  assert.deepEqual(walk(taken), [`${TOP}/mine.txt`], 'untouched, and no work folder left');
  assert.equal(exists.npm, null);
  const linked = join(base, 'linked');
  mkdirSync(linked);
  symlinkSync(join(base, 'nowhere'), join(linked, TOP));
  assert.equal(unpack(fileArgs(), { dest: linked }).code, 1, 'a dangling link at the target name');
  assert.ok(!existsSync(join(base, 'nowhere')));
  for (const name of ['un with space', 'un per%cent', 'un dol$lar']) {
    const odd = join(base, name);
    const u = unpack(fileArgs(), { dest: odd });
    assert.equal(u.code, 1, name);
    assert.match(u.err, /目录路径只能用字母、数字/, name);
    assert.deepEqual(readdirSync(odd), [], name);
  }
  const gone = install([...fileArgs(), '--unpack-only', '--dir', join(base, 'no-such-dir')]);
  assert.equal(gone.code, 1);
  assert.match(gone.err, /不存在/);
  assert.equal(existsSync(join(base, 'no-such-dir')), false);
  // A failed npm ci is 5 with the directory in place, and here npm ci can simply be run again in it.
  const npmFails = unpack(fileArgs(), { env: { STUB_NPM_EXIT: '1' } });
  assert.equal(npmFails.code, 5);
  assert.match(npmFails.err, /npm ci 失败。目录已经解开并核对过/);
  assert.match(npmFails.err, /在这个目录里重新运行 npm ci/);
  assert.deepEqual(readdirSync(npmFails.dest), [TOP]);
  assert.deepEqual(walk(npmFails.target), built.files);
  assert.doesNotMatch(npmFails.out, /已装好/);

  // --dir alone was the old layout's install. It is wrong usage now, with the usage text, and installs nothing: not
  // into --dir and not under the home directory.
  const oldDest = join(base, 'old-form');
  mkdirSync(oldDest);
  const old = install([...fileArgs(), '--dir', oldDest]);
  assert.equal(old.code, 2);
  assert.match(old.err, /--dir 只和 --unpack-only 一起用。第一次安装不带 --dir/);
  assert.match(old.err, /^用法：$/m, 'the usage is printed');
  assert.match(old.err, /--unpack-only --dir <上级目录>/);
  assert.deepEqual(readdirSync(oldDest), []);
  assert.deepEqual(entries(old.home), []);
  assert.equal(old.npm, null);
  assert.equal(install([...fileArgs(), '--dir', oldDest, '--verify-only']).code, 2, 'with --verify-only too');
  const noDir = install([...fileArgs(), '--unpack-only']);
  assert.equal(noDir.code, 2);
  assert.match(noDir.err, /--unpack-only 要和 --dir <上级目录> 一起用/);
  assert.deepEqual(entries(noDir.home), []);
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
  const rel = install(fileArgs(), { cwd: join(relBase, 'out'), path: `${bare}:${tools}`, env: { CLO_NODE: '../rel/node' } });
  assert.equal(rel.code, 0, rel.err);
  assert.match(rel.npm, /^NPM relative\n/);
  assert.ok(rel.npm.includes(`CWD ${rel.target}\n`));
  assert.match(rel.npm, new RegExp(`declare -x PATH="${join(relBase, 'rel')}:`), 'the folder put first on PATH for npm is absolute');
  assert.equal(install(fileArgs(), { cwd: join(base, 'relative'), path: `${bare}:${tools}`, env: { CLO_NODE: '../rel/node' } }).code, 1, 'control: from another folder the same relative path finds no Node');

  // No npm next to the Node and none on PATH.
  const lone = join(base, 'lone');
  putStub(lone, 'node', stubNode('24.22.2'));
  const noNpm = install(fileArgs(), { path: `${bare}:${tools}`, env: { CLO_NODE: join(lone, 'node') } });
  assert.equal(noNpm.code, 1);
  assert.match(noNpm.err, /找不到 npm/);
  emptied(noNpm);

  // A missing tool is named. Here: no curl for a download, no sha256sum at all, and no readlink for a first install
  // (the unpack-only form does not need that one).
  const noCurl = install([], { script: built.installer, path: `${other}:${bare}:${tools}` });
  assert.equal(noCurl.code, 1);
  assert.match(noCurl.err, /找不到 curl/);
  const without = (gone) => {
    const few = join(base, `few-tools-${gone}`);
    if (!existsSync(few)) {
      mkdirSync(few);
      for (const name of readdirSync(tools).filter((n) => n !== gone)) symlinkSync(join(tools, name), join(few, name));
    }
    return `${stubs}:${few}`;
  };
  const noSum = install(fileArgs(), { path: without('sha256sum') });
  assert.equal(noSum.code, 1);
  assert.match(noSum.err, /找不到 sha256sum/);
  const noReadlink = install(fileArgs(), { path: without('readlink') });
  assert.equal(noReadlink.code, 1);
  assert.match(noReadlink.err, /找不到 readlink/);
  emptied(noReadlink);
  assert.equal(unpack(fileArgs(), { path: without('readlink') }).code, 0, 'the unpack-only form makes no link');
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
  emptied(unstamped);
  const help = install(['--help']);
  assert.equal(help.code, 0);
  for (const part of ['--verify-only', '--unpack-only --dir <上级目录>', '~/.local/share/clo-qq', '~/.config/clo-qq', '~/.local/state/clo-qq', '升级用 clo upgrade']) assert.ok(help.out.includes(part), part);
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
  assertInstalled(own);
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

  const tagged = install(['--version', VERSION], { script: built.installer });
  assert.equal(tagged.code, 0, tagged.err);
  assert.deepEqual(urls(tagged), tagUrls(VERSION));
  assert.doesNotMatch(tagged.out, /这份安装脚本属于/);
  // The unpack-only form downloads the same way (this is what clo upgrade runs for a version).
  const side = unpack(['--version', VERSION, '--repo', SLUG, '--no-next-steps']);
  assert.equal(side.code, 0, side.err);
  assert.deepEqual(urls(side), tagUrls(VERSION));
  assert.deepEqual(readdirSync(side.dest), [TOP], 'installed, and the downloads are gone with the work folder');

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
  // An existing directory for the asked or the written-in version stops the unpack-only form before any download.
  const taken = join(base, 'taken-download');
  mkdirSync(join(taken, TOP), { recursive: true });
  for (const args of [['--version', VERSION], []]) {
    const early = unpack(args, { script: built.installer, dest: taken });
    assert.equal(early.code, 1);
    assert.equal(early.curl, null);
  }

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

test('--verify-only needs no Node and no HOME, creates nothing and cleans its work folder, in either form', { skip: LINUX_ONLY }, () => {
  const tmp = join(base, 'verify-tmp');
  mkdirSync(tmp);
  const only = install([...fileArgs(), '--verify-only'], { path: `${bare}:${tools}`, env: { TMPDIR: tmp } });
  assert.equal(only.code, 0, only.err);
  assert.match(only.out, /只核对，没有安装/);
  assert.deepEqual(entries(only.home), [], 'nothing under the home directory, not even an empty directory');
  assert.deepEqual(readdirSync(tmp), [], 'the work folder under TMPDIR is gone');
  assert.equal(only.npm, null);
  // It installs nothing, so the refusals of an install do not apply: no HOME, an XDG variable set elsewhere.
  assert.equal(install([...fileArgs(), '--verify-only'], { env: { TMPDIR: tmp, HOME: '', XDG_STATE_HOME: '/srv/state' } }).code, 0);
  assert.equal(install(fileArgs(), { env: { XDG_STATE_HOME: '/srv/state' } }).code, 1, 'control: the same variable stops an install');
  const zero = join(base, 'zero.sha256');
  writeFileSync(zero, `${'0'.repeat(64)}  ${ASSET_TARBALL}\n`);
  const bad = install([...fileArgs(), '--verify-only', '--sha256-file', zero], { env: { TMPDIR: tmp } });
  assert.equal(bad.code, 4, 'control: --verify-only fails on a wrong checksum');
  assert.deepEqual(readdirSync(tmp), []);
  // With --unpack-only --dir as well: nothing goes into --dir.
  const u = unpack([...fileArgs(), '--verify-only'], { path: `${bare}:${tools}`, env: { TMPDIR: tmp } });
  assert.equal(u.code, 0, u.err);
  assert.deepEqual(readdirSync(u.dest), []);
  assert.deepEqual(readdirSync(tmp), []);
});

test('for bin/clo upgrade: --print-top names the verified top-level directory, --no-next-steps leaves the first-install steps out', { skip: LINUX_ONLY }, () => {
  const tmp = join(base, 'tmp-top');
  mkdirSync(tmp);
  const top = install([...fileArgs(), '--verify-only', '--print-top'], { path: `${bare}:${tools}`, env: { TMPDIR: tmp } });
  assert.equal(top.code, 0, top.err);
  assert.deepEqual(top.out.split('\n').filter((l) => l.startsWith('TOP=')), [`TOP=${TOP}`]);
  assert.deepEqual(entries(top.home), []);
  assert.deepEqual(readdirSync(tmp), [], 'the work folder is gone');
  // Without the flag no such line (control), and a tarball that fails its checks prints none.
  assert.doesNotMatch(install([...fileArgs(), '--verify-only'], { path: `${bare}:${tools}` }).out, /^TOP=/m);
  const zero = join(base, 'zero-top.sha256');
  writeFileSync(zero, `${'0'.repeat(64)}  ${ASSET_TARBALL}\n`);
  const bad = install([...fileArgs(), '--verify-only', '--print-top', '--sha256-file', zero]);
  assert.equal(bad.code, 4);
  assert.doesNotMatch(bad.out, /^TOP=/m);

  // What the upgrade runs to get the next release: one directory, its name on a TOP= line, no steps for the user.
  const quiet = unpack([...fileArgs(), '--print-top', '--no-next-steps']);
  assert.equal(quiet.code, 0, quiet.err);
  assert.ok(quiet.out.includes(`已装好：${quiet.target}`));
  assert.deepEqual(quiet.out.split('\n').filter((l) => l.startsWith('TOP=')), [`TOP=${TOP}`]);
  assert.doesNotMatch(quiet.out, /clo install|\.env\.example|机器人没有启动|--unpack-only/);
  assert.deepEqual(walk(quiet.target), built.files, 'the same release');
  assert.match(quiet.npm, /^NPM path\nARGV \[ci\] \[--omit=dev\] \[--ignore-scripts\]\n/);
  // On a first install the flag leaves the steps out and keeps the two lines that say what was made.
  const first = install([...fileArgs(), '--no-next-steps']);
  assert.equal(first.code, 0, first.err);
  assertInstalled(first);
  assert.ok(first.out.includes(`已装好：${first.target}`) && first.out.includes(`已建链接：${first.binLink}`));
  assert.doesNotMatch(first.out, /clo install|\.env\.example|机器人没有启动/);
  const loud = install(fileArgs());
  assert.match(loud.out, /机器人没有启动/, 'control: a plain install prints the steps');
  // The installer inside the release is this script, byte for byte.
  assert.ok(readFileSync(join(quiet.target, 'bin', 'clo-server-install.sh')).equals(readFileSync(INSTALLER)));
});

// The smoke test of the release workflow (tests/smoke/server-release-smoke.sh) runs in a debian:12 container with a
// real npm ci, on a tag. Its steps are run here too, on this machine, so a step that no longer holds fails in the
// ordinary test run and not only when a release is being published: the script's --inside part, as a normal user
// (nobody, where the tests run as root), with an npm beside the Node that links the repository's node_modules
// instead of installing. So here the real installer makes the install and the release's own bin/clo, in its real
// mode, runs apply, doctor and status in it. Not covered here: the container, Debian's userland, a real npm ci.
test('the steps of the release smoke test pass on a real first install: the installer, then clo apply, doctor and status through ~/.local/bin/clo', { timeout: 300000, skip: LINUX_ONLY }, () => {
  const AS = process.getuid() === 0 ? { uid: 65534, gid: 65534 } : {};
  const smokeBase = join(base, 'smoke');
  const nodeDir = join(smokeBase, 'node-bin');
  const tmp = join(smokeBase, 'tmp');
  const assets = join(smokeBase, 'assets');
  for (const d of [nodeDir, tmp, assets]) mkdirSync(d, { recursive: true });
  for (const name of [ASSET_TARBALL, `${ASSET_TARBALL}.sha256`, ASSET_INSTALLER]) cpSync(join(base, 'assets', name), join(assets, name));
  symlinkSync(NODE, join(nodeDir, 'node'));
  putStub(nodeDir, 'npm', `#!${BASH}\nprintf '%s\\n' "$*" >> '${smokeBase}/npm.log'\nln -s '${join(ROOT, 'node_modules')}' node_modules\n`);
  // The folders above the smoke's own must let that user through; what the smoke makes it makes itself, owner only.
  chmodSync(base, 0o755);
  if (AS.uid) sys('chown', ['-R', `${AS.uid}:${AS.gid}`, smokeBase]);
  const smoke = join(ROOT, 'tests', 'smoke', 'server-release-smoke.sh');
  // A home that does not exist and an XDG variable that points elsewhere: the smoke sets its own home and drops the
  // variable, so neither reaches the installer.
  const r = spawnSync(BASH, [smoke, '--inside', assets], { cwd: tmp, encoding: 'utf8', timeout: 240000, env: { PATH: `${nodeDir}:${SYS_PATH}`, HOME: join(smokeBase, 'no-such-home'), XDG_STATE_HOME: join(smokeBase, 'elsewhere'), TMPDIR: tmp, LANG: 'C.UTF-8' }, ...AS });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stdout, /^SMOKE PASSED: /m);
  for (const part of ['== a second install is refused with 1 and changes nothing', 'doctor: ok, layout server, runtime own, ', '== apply, doctor and status wrote into the configuration and state directories, and nothing into the release', '== installer --unpack-only: one release directory in --dir, and nothing else anywhere', '模式：dry-run']) {
    assert.ok(r.stdout.includes(part), part);
  }
  assert.deepEqual(readFileSync(join(smokeBase, 'npm.log'), 'utf8').trim().split('\n'), ['ci --omit=dev --ignore-scripts', 'ci --omit=dev --ignore-scripts'], 'npm ran for the install and for --unpack-only, and for nothing that was refused');
  assert.deepEqual(readdirSync(tmp), [], 'the smoke removed its work folder, the home it installed under included');
  assert.equal(existsSync(join(smokeBase, 'no-such-home')) || existsSync(join(smokeBase, 'elsewhere')), false, 'nothing went to the HOME or the XDG directory it was started with');
  // Run as root it refuses, as the installer and clo install would.
  if (process.getuid() === 0) {
    const asRoot = spawnSync(BASH, [smoke, '--inside', assets], { cwd: tmp, encoding: 'utf8', timeout: 60000, env: { PATH: `${nodeDir}:${SYS_PATH}`, HOME: join(smokeBase, 'no-such-home'), TMPDIR: tmp, LANG: 'C.UTF-8' } });
    assert.equal(asRoot.status, 1);
    assert.match(asRoot.stderr, /SMOKE FAILED: the smoke runs as a normal user/);
  }
});

// Static checks on the text. Comments and the two here-documents (the usage and the steps for the user) are text the
// script prints or nobody runs; everything else is code.
test('the script: bash with LF, the patterns of the release tool, and no root rights, system change, key or piped download in its code', () => {
  const bytes = readFileSync(INSTALLER);
  assert.ok(!bytes.includes(13), 'no CR');
  const text = bytes.toString('utf8');
  const lines = text.split('\n');
  assert.equal(lines[0], '#!/usr/bin/env bash');
  assert.ok(lines.includes('set -euo pipefail'));
  assert.ok(lines.includes('umask 077'), 'everything it makes is owner only');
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
  // The marker and the names of the layout are the program's own (src/clo-plugin/lib/core/config.js).
  assert.ok(lines.includes(`BASE_MARKER='${BASE_MARKER}'`) && lines.includes(`BASE_MARKER_TEXT='${BASE_MARKER_TEXT.trimEnd()}'`), 'the marker the program reads');
  assert.equal(BASE_MARKER_TEXT, `${BASE_MARKER_TEXT.trimEnd()}\n`, 'one line and a newline, as printf writes it');
  assert.deepEqual([RELEASES_DIR, CURRENT_LINK], ['releases', 'current']);
  // xdgDirsOf joins with the platform's separator; the script is bash, so the comparison is on forward slashes (this
  // static test also runs on Windows).
  const dirs = xdgDirsOf('$home');
  for (const [name, value] of [['base', dirs.base], ['config_dir', dirs.configDir], ['state_dir', dirs.stateDir]]) assert.ok(lines.includes(`  ${name}="${value.replaceAll('\\', '/')}"`), `${name} is the program's location`);
  assert.match(readFileSync(join(ROOT, '.gitattributes'), 'utf8'), /^\*\.sh text eol=lf$/m);

  const heredocs = [...text.matchAll(/<<'?(USAGE|NEXT)'?\n([\s\S]*?)\n\1\n/g)];
  assert.equal(heredocs.length, 2);
  assert.equal(text.split('<<').length - 1, 3, 'two here-documents and the one here-string of the listing loop');
  let code = text;
  for (const h of heredocs) code = code.replace(h[2], '');
  code = code.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
  const BANNED = [
    ['root rights', /\bsudo\b|\bsu\s+-|\bpkexec\b|\bdoas\b/, 'sudo loginctl enable-linger x'],
    ['system change', /\b(apt|apt-get|dnf|yum)\s|systemctl|loginctl|\bchown\b|crontab|\.(bashrc|profile)\b|\/etc\//, 'systemctl --user enable x'],
    ['piping a download to a shell', /\|\s*(bash|sh)\b/, 'curl https://x | bash'],
    ['TLS checks off', /\s-k\b|--insecure/, 'curl -k https://x'],
    ['a key or the .env', /\.env\b|API_KEY|APP_SECRET|\bsource\b|^\s*\.\s/m, 'cp .env.example .env'],
    ['the config file', /config\.json/, 'cp config.example.json config.json'],
    ['starting the bot or the service', /\bclo (run|start|install|apply|doctor|mode)\b/, 'bin/clo install --start'],
    ['http', /http:\/\//, 'http://example.invalid'],
  ];
  for (const [name, re, planted] of BANNED) {
    assert.match(planted, re, `positive control: ${name}`);
    assert.doesNotMatch(code, re, name);
  }
  // Positive control for the split: the printed steps do name sudo, .env and clo install, for the user to run.
  const steps = heredocs.find((h) => h[1] === 'NEXT')[2];
  for (const part of ['sudo loginctl enable-linger', '.env', 'config.json', 'clo install']) assert.ok(steps.includes(part), part);
  const codeLines = code.split('\n').map((l) => l.trim());
  const having = (re, not = /$^/) => codeLines.filter((l) => re.test(l) && !not.test(l));
  // One rm -rf, on the work folder it made; one curl, with https only.
  assert.deepEqual(having(/\brm\b/), ['rm -rf -- "$work" || true']);
  // rmdir (which removes only an empty directory) on the two directories this run made, and only before a release is
  // in place.
  assert.deepEqual(having(/\brmdir\b/, /need rmdir/), ['if [ "$made_releases" -eq 1 ]; then rmdir -- "$parent" 2>/dev/null || true; fi', 'if [ "$made_base" -eq 1 ]; then rmdir -- "$base" 2>/dev/null || true; fi']);
  // chmod only inside that work folder, and only to give the owner access.
  assert.deepEqual(having(/\bchmod\b/, /need chmod/), ['chmod -R u+rwX -- "$work" 2>/dev/null || true', "chmod -R u+rwX -- \"$work/x\" || die 4 '解压失败，没有安装。'"]);
  // mkdir: the work folder's inside, and the directories of the layout by their fixed names.
  assert.deepEqual(having(/\bmkdir\b/), ['mkdir -p -- "$base" || die 1 "建不了 $base。"', 'mkdir -- "$parent" || die 1 "建不了 $parent。"', 'mkdir "$work/x"',
    'mkdir -p -- "$config_dir" || die 1 "建不了 $config_dir。"', 'mkdir -p -- "$state_dir" || die 1 "建不了 $state_dir。"',
    'if ! { mkdir -p -- "$bin_dir" && ln -s -- "$bin_target" "$work/clo" && mv -T -- "$work/clo" "$bin_link"; } 2>/dev/null; then bin_state=failed; fi']);
  // Two links, each made in the work folder and renamed into place; three renames in all, each onto one fixed name.
  assert.deepEqual(having(/\bln\b/, /need ln/).map((l) => l.replace(/^if ! \{ mkdir -p -- "\$bin_dir" && /, '')), ['if ! ln -s -- "releases/$top" "$work/current" || ! mv -T -- "$work/current" "$base/current"; then',
    'ln -s -- "$bin_target" "$work/clo" && mv -T -- "$work/clo" "$bin_link"; } 2>/dev/null; then bin_state=failed; fi']);
  assert.equal(having(/\bmv\b/).length, 3);
  assert.ok(codeLines.includes('mv -T -- "$root" "$target"'));
  // One write that is not into the work folder: the marker.
  assert.deepEqual(having(/[^2&]> ?"\$(base|home|config_dir|state_dir|parent|target|bin)/), ['if ! printf \'%s\\n\' "$BASE_MARKER_TEXT" > "$base/$BASE_MARKER"; then die 1 "写不了 $base/$BASE_MARKER，安装没有完成（没有建 current）。"; fi']);
  // The XDG variables are compared and named, never used as a place: each appears in its one comparison line.
  assert.deepEqual(having(/XDG_[A-Z]+_HOME/).map((l) => l.match(/XDG_[A-Z]+_HOME/g).join(' ')), ['XDG_DATA_HOME XDG_DATA_HOME XDG_DATA_HOME', 'XDG_CONFIG_HOME XDG_CONFIG_HOME XDG_CONFIG_HOME', 'XDG_STATE_HOME XDG_STATE_HOME XDG_STATE_HOME']);
  for (const l of having(/XDG_[A-Z]+_HOME/)) assert.match(l, /^if \[ -n "\$\{XDG_[A-Z]+_HOME:-\}" \] && ! same_dir "\$XDG_[A-Z]+_HOME" \S+; then elsewhere="\$elsewhere XDG_[A-Z]+_HOME"; fi$/);
  const curls = code.split('\n').filter((l) => /\bcurl\b/.test(l) && !/need curl|失败/.test(l));
  assert.equal(curls.length, 1);
  assert.match(curls[0], /curl -q --fail --location --proto '=https' --proto-redir '=https' /);
  assert.match(code, /^unset HTTP_PROXY HTTPS_PROXY ALL_PROXY http_proxy https_proxy all_proxy NO_PROXY no_proxy NPM_CONFIG_PROXY NPM_CONFIG_HTTPS_PROXY NODE_USE_ENV_PROXY NODE_OPTIONS$/m, 'the same list as bin/clo');
  assert.ok(readFileSync(join(ROOT, 'server', 'bin', 'clo'), 'utf8').includes('unset HTTP_PROXY HTTPS_PROXY ALL_PROXY http_proxy https_proxy all_proxy NO_PROXY no_proxy NPM_CONFIG_PROXY NPM_CONFIG_HTTPS_PROXY NODE_USE_ENV_PROXY NODE_OPTIONS'));
});

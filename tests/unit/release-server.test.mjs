// The server release: what it ships and what it never does, the manifest, modes, a deterministic tarball, the import
// walk that keeps OpenClaw out, and the built console refusing a runtime it does not have. Built from a temp git copy of this
// working tree; nothing is sent anywhere and no .env is read (the copy takes no ignored file). Linux only.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { after, before, test } from 'node:test';
import { MANIFEST_FILE } from '../../src/cli/doctor.mjs';
import { SERVER_MARKER } from '../../src/cli/layout.mjs';
import { ASSET_INSTALLER, ASSET_NOTES, ASSET_TARBALL, buildRelease, checkPackageLock, GITHUB_REPO_RE, importClosure, isPrerelease, main, manifestText, NEVER_SHIPPED, ReleaseError, serverConfigTemplate, SHIPPED_INSTALLER, specifiersOf, stampInstaller, VERSION_RE } from '../../src/tools/release-server.mjs';
import { cleanChildEnv } from '../harness/clean-env.mjs';
import { NODE, ROOT } from './_cli-helper.mjs';

const LINUX_ONLY = process.platform === 'linux' ? false : 'Linux only: the release needs GNU tar';
const SYS_PATH = '/usr/local/bin:/usr/bin:/bin';

let base;
let home;
let repo;
let built;
const toolEnv = () => ({ PATH: SYS_PATH, HOME: home });
const gitIn = (dir, ...args) => {
  const r = spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { env: toolEnv(), encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
};
const sha = (buf) => createHash('sha256').update(buf).digest('hex');
const walk = (dir, at = dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name), at) : [relative(at, join(dir, e.name))])).sort();
const walkDirs = (dir) => readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).flatMap((e) => [join(dir, e.name), ...walkDirs(join(dir, e.name))]);

// A git repository holding this working tree's tracked and untracked (not ignored) files, plus planted files that a
// release must never take: tracked on purpose, so only the tool's lists keep them out.
const PLANTED = ['config.json', '.env.local', 'notes.jsonl', 'debug.log', 'dist/old.txt', 'clo-moved-out.json', SERVER_MARKER];
function copyRepo(dest) {
  const r = spawnSync('git', ['-C', ROOT, 'ls-files', '-z', '-co', '--exclude-standard'], { env: toolEnv(), encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const files = r.stdout.split('\0').filter(Boolean);
  assert.ok(!files.includes('.env'), 'the real .env is ignored and never copied');
  for (const f of files) {
    if (!existsSync(join(ROOT, f))) continue;
    mkdirSync(dirname(join(dest, f)), { recursive: true });
    cpSync(join(ROOT, f), join(dest, f));
  }
  for (const f of PLANTED) {
    mkdirSync(dirname(join(dest, f)), { recursive: true });
    writeFileSync(join(dest, f), f === SERVER_MARKER ? '{"planted":true}\n' : 'PLANTED-NEVER-SHIP\n');
  }
  gitIn(dest, 'init', '-q');
  gitIn(dest, 'add', '-A');
  gitIn(dest, 'add', '-f', ...PLANTED);
  gitIn(dest, 'commit', '-q', '-m', 'test');
}

before(() => {
  if (LINUX_ONLY) return;
  base = mkdtempSync(join(tmpdir(), 'clo-release-'));
  home = join(base, 'home');
  repo = join(base, 'repo');
  mkdirSync(home);
  copyRepo(repo);
  built = buildRelease({ repo, out: join(base, 'out1'), env: toolEnv() });
});
after(() => {
  if (base) rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

test('the release holds the own runtime, persona, policy and the templates, and not tests, tools or local files', { skip: LINUX_ONLY }, () => {
  const files = walk(built.dir);
  for (const f of ['src/cli/clo.mjs', 'src/cli/run.mjs', 'src/cli/service.mjs', 'src/cli/layout.mjs', 'src/bot/main.mjs', 'src/bot/services.mjs',
    'src/clo-plugin/lib/channels/qq/connection.js', 'src/clo-plugin/lib/channels/qq/exit.js', 'src/clo-plugin/lib/channels/qq/lease.js', 'src/clo-plugin/lib/channels/qq/startup.js',
    'persona/CONTENT-POLICY.md', 'persona/decision-prompt.zh.md', 'persona/search-notes.zh.md', 'persona/search-notes-inline.zh.md', 'persona/image-notes.zh.md', 'persona/tone-playful.zh.md', 'policy/rules.json', 'policy/self-test-ok.zh.txt',
    'config.example.json', '.env.example', 'package.json', 'package-lock.json', 'versions.lock.json', 'LICENSE', 'README.md', 'bin/clo', SERVER_MARKER, MANIFEST_FILE]) {
    assert.ok(files.includes(f), `ships ${f}`);
  }
  // Every file of the core today: the own runtime reaches all of them.
  const core = walk(join(repo, 'src', 'clo-plugin', 'lib', 'core')).map((f) => `src/clo-plugin/lib/core/${f}`);
  assert.ok(core.length >= 29, 'positive control: the core was read');
  for (const f of core) assert.ok(files.includes(f), f);

  // Each planted file is tracked in the source repository (control), and none is shipped.
  const tracked = gitIn(repo, 'ls-files').split('\n');
  for (const f of PLANTED) assert.ok(tracked.includes(f), `control: ${f} is tracked`);
  assert.ok(!files.includes('config.json'), 'config.json');
  assert.ok(!files.includes('.env.local'), '.env.local');
  assert.ok(!files.includes('.env'), '.env');
  assert.ok(!files.includes('clo-moved-out.json'), 'the moved-out lock of clo move export');
  assert.ok(!files.some((f) => f.endsWith('.jsonl')), '*.jsonl');
  assert.ok(!files.some((f) => f.endsWith('.log')), '*.log');
  assert.ok(!files.some((f) => f.startsWith('dist/')), 'dist/');
  assert.doesNotMatch(readFileSync(join(built.dir, SERVER_MARKER), 'utf8'), /planted/, 'the repository clo-server.json is not copied; the tool writes its own');
  for (const dir of ['tests/', 'docs/', 'scripts/', 'src/tools/', 'server/', '.runtime/', 'captures/', '.private/', 'node_modules/', '.github/', '.claude/']) {
    assert.ok(!files.some((f) => f.startsWith(dir)), dir);
  }
  assert.ok(existsSync(join(repo, 'tests')) && existsSync(join(repo, 'docs')) && existsSync(join(repo, 'src', 'tools')), 'control: the repository has them');
  for (const f of ['CLAUDE.md', 'DECISIONS.md', 'src/tools/q5-probe.mjs', 'tests/tooling/package.json', 'scripts/setup.sh']) {
    assert.ok(existsSync(join(repo, f)), `control: ${f} exists`);
    assert.ok(!files.includes(f), `not shipped: ${f}`);
  }
  assert.ok(!files.some((f) => f.startsWith('persona/.') || f.startsWith('policy/.')), 'no dotfiles from persona/ and policy/');
  // The final guard matches each kind of file it is there for.
  for (const f of ['tests/x.mjs', 'runtime-lock/package-lock.json', 'CLAUDE.md', '.env', '.env.local', 'config.json', 'a.jsonl', 'b.log', 'dist/x', 'server/bin/clo', 'clo-moved-out.json']) {
    assert.ok(NEVER_SHIPPED.some((re) => re.test(f)), `guard: ${f}`);
  }
  assert.ok(!NEVER_SHIPPED.some((re) => re.test('.env.example')), 'control: .env.example passes the guard');
  assert.deepEqual(built.externals, ['@tencent-connect/qqbot-nodejs', ...built.externals.filter((e) => e.startsWith('node:'))].sort(), 'only node: modules and the SDK');
  const marker = JSON.parse(readFileSync(join(built.dir, SERVER_MARKER), 'utf8'));
  assert.deepEqual(marker, { layout: 'server', commit: built.commit, dirty: false, engines: '>=24.22.1 <25' });
  assert.equal(readFileSync(join(built.dir, 'bin', 'clo'), 'utf8'), readFileSync(join(repo, 'server', 'bin', 'clo'), 'utf8'), 'bin/clo is the launcher');
});

test('the manifest names every file but itself, with the right sha256, in sha256sum -c format', { skip: LINUX_ONLY }, () => {
  const text = readFileSync(join(built.dir, MANIFEST_FILE), 'utf8');
  const lines = text.trim().split('\n');
  const named = lines.map((l) => /^([0-9a-f]{64}) {2}(.+)$/.exec(l));
  assert.ok(named.every(Boolean), 'every line is "<sha256>  <path>"');
  assert.deepEqual(named.map((m) => m[2]), walk(built.dir).filter((f) => f !== MANIFEST_FILE));
  assert.deepEqual(named.map((m) => m[2]), [...named.map((m) => m[2])].sort(), 'sorted');
  for (const m of named) assert.equal(m[1], sha(readFileSync(join(built.dir, m[2]))), m[2]);
  const check = spawnSync('sha256sum', ['-c', '--quiet', MANIFEST_FILE], { cwd: built.dir, env: toolEnv(), encoding: 'utf8' });
  assert.equal(check.status, 0, check.stdout + check.stderr);
  // Control: a changed file fails the same check.
  const copy = join(base, 'manifest-control');
  cpSync(built.dir, copy, { recursive: true });
  writeFileSync(join(copy, 'README.md'), 'changed\n');
  assert.notEqual(spawnSync('sha256sum', ['-c', '--quiet', MANIFEST_FILE], { cwd: copy, env: toolEnv() }).status, 0);
  assert.equal(manifestText([{ path: 'b', bytes: Buffer.from('2') }, { path: 'a', bytes: Buffer.from('1') }]), `${sha('1')}  a\n${sha('2')}  b\n`);
});

test('config.example.json ships byte for byte, names no runtime, and a template naming another runtime stops the build', { skip: LINUX_ONLY }, () => {
  const src = readFileSync(join(repo, 'config.example.json'), 'utf8');
  const out = readFileSync(join(built.dir, 'config.example.json'), 'utf8');
  assert.equal(out, src);
  assert.equal(JSON.parse(out).runtime, undefined, 'the template names no runtime: the one there is runs');
  assert.equal(serverConfigTemplate('{"runtime": "own"}'), '{"runtime": "own"}', 'control: own passes as it is');
  assert.equal(serverConfigTemplate('{"x": {"runtime": "openclaw"}}'), '{"x": {"runtime": "openclaw"}}', 'control: only the top-level key is the runtime');
  assert.throws(() => serverConfigTemplate('{"runtime": "openclaw"}'), ReleaseError);
  assert.throws(() => serverConfigTemplate('{"runtime": "other"}'), ReleaseError);
  assert.throws(() => serverConfigTemplate('not json'), ReleaseError);
});

test('modes: files 0644, bin/clo 0755, directories 0755; the tarball lists exactly the directory', { skip: LINUX_ONLY }, () => {
  for (const f of walk(built.dir)) {
    assert.equal(statSync(join(built.dir, f)).mode & 0o777, f === 'bin/clo' ? 0o755 : 0o644, f);
  }
  for (const d of [built.dir, ...walkDirs(built.dir)]) assert.equal(statSync(d).mode & 0o777, 0o755, d);
  const listing = spawnSync('tar', ['-tzf', built.tarball], { env: toolEnv(), encoding: 'utf8' });
  assert.equal(listing.status, 0, listing.stderr);
  const inTar = listing.stdout.split('\n').filter((l) => l && !l.endsWith('/')).map((l) => l.slice(built.name.length + 1)).sort();
  assert.deepEqual(inTar, walk(built.dir));
  const verbose = spawnSync('tar', ['-tvzf', built.tarball], { env: toolEnv(), encoding: 'utf8' }).stdout;
  assert.match(verbose, /^-rwxr-xr-x 0\/0 .*\/bin\/clo$/m, 'bin/clo keeps its mode, owned by 0/0');
  assert.equal(readFileSync(`${built.tarball}.sha256`, 'utf8'), `${sha(readFileSync(built.tarball))}  ${built.name}.tar.gz\n`);
});

test('two builds of one commit give the same tarball; an existing target is refused', { skip: LINUX_ONLY }, () => {
  const again = buildRelease({ repo, out: join(base, 'out2'), env: toolEnv() });
  assert.equal(again.sha256, built.sha256);
  assert.equal(again.name, built.name);
  assert.throws(() => buildRelease({ repo, out: join(base, 'out1'), env: toolEnv() }), /已经存在/);
  assert.ok(existsSync(join(built.dir, 'bin', 'clo')), 'the earlier release is left as it was');
});

test('an untracked or ignored file in persona/ or policy/ stops the build; a clean tree builds', { skip: LINUX_ONLY }, () => {
  writeFileSync(join(repo, 'persona', 'group-notice.local.md'), 'local\n');
  assert.throws(() => buildRelease({ repo, out: join(base, 'out-stray'), env: toolEnv() }), /没跟踪/);
  rmSync(join(repo, 'persona', 'group-notice.local.md'));
  // Ignored by *.log, still refused.
  writeFileSync(join(repo, 'policy', 'local.log'), 'x\n');
  assert.throws(() => buildRelease({ repo, out: join(base, 'out-stray'), env: toolEnv() }), /没跟踪/);
  rmSync(join(repo, 'policy', 'local.log'));
  assert.equal(existsSync(join(base, 'out-stray')), false, 'nothing was written');
  const clean = buildRelease({ repo, out: join(base, 'out-stray'), env: toolEnv() });
  assert.equal(clean.sha256, built.sha256, 'control: the clean tree builds');
});

test('a dirty tree is marked; a file outside git is refused', { skip: LINUX_ONLY }, () => {
  const dirtyRepo = join(base, 'dirty');
  cpSync(repo, dirtyRepo, { recursive: true });
  writeFileSync(join(dirtyRepo, 'README.md'), `${readFileSync(join(dirtyRepo, 'README.md'), 'utf8')}\nlocal change\n`);
  const d = buildRelease({ repo: dirtyRepo, out: join(base, 'out-dirty'), env: toolEnv() });
  assert.match(d.name, /-dirty$/);
  assert.equal(JSON.parse(readFileSync(join(d.dir, SERVER_MARKER), 'utf8')).dirty, true);
  assert.match(readFileSync(join(d.dir, 'README.md'), 'utf8'), /local change/, 'the working tree is what ships');
  const noGit = join(base, 'nogit');
  mkdirSync(noGit);
  assert.throws(() => buildRelease({ repo: noGit, out: join(base, 'out-nogit'), env: toolEnv() }), /不是 git 仓库/);
});

test('--version names the directory and the marker, and refuses a dirty tree or a malformed version', { skip: LINUX_ONLY }, () => {
  const version = 'v1.2.3-rc1';
  const out = join(base, 'out-version');
  const v = buildRelease({ repo, out, version, env: toolEnv() });
  assert.equal(v.name, `clo-server-${version}`);
  assert.equal(v.tarball, join(out, `clo-server-${version}.tar.gz`));
  assert.deepEqual(JSON.parse(readFileSync(join(v.dir, SERVER_MARKER), 'utf8')), { layout: 'server', version, commit: built.commit, dirty: false, engines: '>=24.22.1 <25' });
  assert.equal(readFileSync(`${v.tarball}.sha256`, 'utf8'), `${sha(readFileSync(v.tarball))}  clo-server-${version}.tar.gz\n`);
  const listing = spawnSync('tar', ['-tzf', v.tarball], { env: toolEnv(), encoding: 'utf8' }).stdout.split('\n').filter(Boolean);
  assert.ok(listing.length > 50 && listing.every((l) => l.startsWith(`clo-server-${version}/`)), 'one top-level directory, named after the version');
  assert.deepEqual(v.files, built.files, 'the same files as a build with no version');
  assert.equal(built.version, null, 'control: the first build had no version');
  assert.equal(built.name, `clo-server-${built.commit.slice(0, 7)}`, 'and keeps the commit name');

  assert.equal(v.prerelease, true, 'a -rcN version is a pre-release');
  assert.equal(built.prerelease, false, 'control: a build with no version is not one');

  // Only vMAJOR.MINOR.PATCH and vMAJOR.MINOR.PATCH-rcN. The dotted and the named suffixes the pattern used to take are refused.
  for (const bad of ['', '1.2.3', 'v1.2', 'v1.0', 'v1.2.3-', 'v1.2.3_x', 'v1.2.3/..', 'v1.2.3 x', 'V1.2.3', 'v1.2.3-rc/1', 'v1.0.0-rc.1', 'v1.0.0-beta', 'v1.0.0-rc', 'v1.0.0-rc0', 'v1.0.0-rc01', 'v1.0.0-RC1', 'v1.0.0-rc1.2', 'v1.0.0-rc1-rc2',
    'v01.0.0', 'v1.00.0', 'v1.0.0.0', 'v1.0.0rc1', 'v1.0.0-rc1\n', 'v1.0.0-alpha1']) {
    assert.throws(() => buildRelease({ repo, out: join(base, 'out-badversion'), version: bad, env: toolEnv() }), /--version/, JSON.stringify(bad));
    assert.equal(VERSION_RE.test(bad), false, bad);
  }
  for (const good of ['v0.0.1', 'v1.0.0', 'v1.2.3', 'v1.0.0-rc1', 'v10.20.30-rc12', 'v0.10.0-rc10']) assert.ok(VERSION_RE.test(good), good);
  assert.equal(VERSION_RE.source, '^v(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)(-rc[1-9][0-9]*)?$');
  for (const [tag, pre] of [['v1.0.0', false], ['v1.0.0-rc1', true], ['v2.3.4-rc10', true], ['v1.0.0-rc.1', false], ['v1.0.0-beta', false], ['', false], [null, false]]) assert.equal(isPrerelease(tag), pre, String(tag));
  assert.equal(existsSync(join(base, 'out-badversion')), false, 'nothing was written');

  const dirtyRepo = join(base, 'dirty-version');
  cpSync(repo, dirtyRepo, { recursive: true });
  writeFileSync(join(dirtyRepo, 'README.md'), `${readFileSync(join(dirtyRepo, 'README.md'), 'utf8')}\nlocal change\n`);
  assert.throws(() => buildRelease({ repo: dirtyRepo, out: join(base, 'out-dirty-version'), version: 'v1.2.3', env: toolEnv() }), /未提交的改动/);
  assert.equal(existsSync(join(base, 'out-dirty-version')), false, 'nothing was written');
  const lines = [];
  assert.equal(main(['--repo', dirtyRepo, '--out', join(base, 'out-dirty-version'), '--version', 'v1.2.3'], { out: () => {}, err: (l) => lines.push(l), env: toolEnv() }), 2);
  assert.match(lines.join('\n'), /^不打包：.*未提交的改动/);
  assert.equal(main(['--repo', dirtyRepo, '--version'], { out: () => {}, err: () => {}, env: toolEnv() }), 2, 'a flag with no value');
  // Control: the same dirty tree builds when no version is asked for, marked as before.
  assert.match(buildRelease({ repo: dirtyRepo, out: join(base, 'out-dirty-version'), env: toolEnv() }).name, /-dirty$/);
});

test('--assets writes the tarball, its .sha256, the installer and the notes under fixed names', { skip: LINUX_ONLY }, () => {
  const out = join(base, 'out-assets');
  const slug = 'example-owner/clo-qq';
  const a = buildRelease({ repo, out, version: 'v1.2.3', assets: slug, env: toolEnv() });
  assert.deepEqual(readdirSync(out).sort(), [ASSET_INSTALLER, 'clo-server-v1.2.3', ASSET_TARBALL, `${ASSET_TARBALL}.sha256`, ASSET_NOTES].sort());
  assert.deepEqual([ASSET_TARBALL, ASSET_INSTALLER], ['clo-server.tar.gz', 'clo-server-install.sh'], 'the names server/install.sh and the workflow use');
  // The checksum line names the asset, so sha256sum -c works next to it; a changed tarball fails it (control).
  assert.equal(readFileSync(join(out, `${ASSET_TARBALL}.sha256`), 'utf8'), `${sha(readFileSync(a.tarball))}  ${ASSET_TARBALL}\n`);
  const check = () => spawnSync('sha256sum', ['-c', `${ASSET_TARBALL}.sha256`], { cwd: out, env: toolEnv(), encoding: 'utf8' });
  assert.equal(check().status, 0);
  // Against a build with the version alone: the same files, and only the marker (which names the repository, for
  // bin/clo upgrade) and the manifest that lists it differ.
  const plain = buildRelease({ repo, out: join(base, 'out-assets-plain'), version: 'v1.2.3', env: toolEnv() });
  assert.deepEqual(a.files, plain.files);
  const differing = a.files.filter((f) => !readFileSync(join(a.dir, f)).equals(readFileSync(join(plain.dir, f))));
  assert.deepEqual(differing, ['MANIFEST.sha256', 'clo-server.json']);
  assert.equal(JSON.parse(readFileSync(join(a.dir, 'clo-server.json'), 'utf8')).repo, slug);
  assert.equal(Object.hasOwn(JSON.parse(readFileSync(join(plain.dir, 'clo-server.json'), 'utf8')), 'repo'), false, 'control: no repository without --assets');
  assert.notEqual(a.sha256, plain.sha256);
  assert.equal(plain.installer, null);
  assert.equal(existsSync(join(base, 'out-assets-plain', ASSET_INSTALLER)), false, 'control: no installer without --assets');

  assert.equal(a.prerelease, false, 'a version without the suffix is a final release');
  // The installer: the tracked file with its repository and version lines filled in, and not inside the tarball.
  const tracked = readFileSync(join(repo, 'server', 'install.sh'), 'utf8');
  const stamped = readFileSync(a.installer, 'utf8');
  const changed = stamped.split('\n').filter((l, i) => l !== tracked.split('\n')[i]);
  assert.deepEqual(changed, [`CLO_REPO_DEFAULT='${slug}'`, "CLO_VERSION_DEFAULT='v1.2.3'"], 'the installer of a release names that release');
  assert.ok(tracked.split('\n').includes("CLO_VERSION_DEFAULT=''"), 'control: the tracked script names no version');
  assert.equal(stamped.split('\n').length, tracked.split('\n').length);
  // Inside the tarball: the tracked script as it is (not the stamped one), under bin/, listed in the manifest. It is
  // what bin/clo upgrade runs, and it takes the repository from the marker.
  assert.deepEqual(a.files.filter((f) => /install\.sh$/.test(f)), [SHIPPED_INSTALLER.to]);
  assert.equal(SHIPPED_INSTALLER.to, 'bin/clo-server-install.sh');
  for (const b of [a, plain]) {
    assert.equal(readFileSync(join(b.dir, SHIPPED_INSTALLER.to), 'utf8'), tracked);
    assert.match(readFileSync(join(b.dir, 'MANIFEST.sha256'), 'utf8'), new RegExp(`^${sha(Buffer.from(tracked))}  bin/clo-server-install\\.sh$`, 'm'));
  }
  assert.notEqual(stamped, tracked, 'control: the stamped asset is another text');
  assert.throws(() => stampInstaller('#!/usr/bin/env bash\n', slug), /出现了 0 次/);
  assert.throws(() => stampInstaller("CLO_REPO_DEFAULT=''\nCLO_REPO_DEFAULT=''\n", slug), /出现了 2 次/);
  assert.throws(() => stampInstaller("CLO_REPO_DEFAULT=''\n", slug, 'v1.2.3'), /CLO_VERSION_DEFAULT='' 这一行出现了 0 次/);
  assert.throws(() => stampInstaller("CLO_REPO_DEFAULT=''\nCLO_VERSION_DEFAULT=''\nCLO_VERSION_DEFAULT=''\n", slug, 'v1.2.3'), /出现了 2 次/);
  assert.throws(() => stampInstaller(tracked, slug, 'v1.0.0-rc.1'), /--version/);
  assert.equal(stampInstaller("CLO_REPO_DEFAULT=''\nCLO_VERSION_DEFAULT=''\n", slug, 'v1.0.0-rc1'), `CLO_REPO_DEFAULT='${slug}'\nCLO_VERSION_DEFAULT='v1.0.0-rc1'\n`);
  for (const bad of ['owner', 'a b/c', 'owner/repo/x', '../x', "o/r'; x", '-o/r', 'o/r$(x)', '']) {
    assert.equal(GITHUB_REPO_RE.test(bad), false, bad);
    assert.throws(() => buildRelease({ repo, out: join(base, 'out-badslug'), assets: bad, env: toolEnv() }), /owner\/name/, bad);
  }
  assert.equal(existsSync(join(base, 'out-badslug')), false);

  // The notes of a final release: version, commit, checksum, the install commands through latest/download (each in
  // its own block), that the installer installs this version, and the status.
  const notes = readFileSync(a.notes, 'utf8');
  for (const part of ['v1.2.3', a.commit, a.sha256, `\n\`\`\`bash\ncurl -fsSLO https://github.com/${slug}/releases/latest/download/${ASSET_INSTALLER}\n\`\`\`\n\n\`\`\`bash\nbash ${ASSET_INSTALLER}\n\`\`\`\n`,
    '最新的正式发布', '把地址里的 `latest/download` 换成 `download/v1.2.3`', '这一版的安装脚本装的是这一版（v1.2.3）', '加 `--latest`', '真实群的验收没有做完', '旧布局（程序、配置和状态在同一个 `clo-server-<版本>/` 目录里）在一台真实服务器上跑过一次，只在测试群里（2026-12-15，一次样本）', '旧布局的 `clo upgrade` 在那台服务器上跑过两次升级和一次回滚（`v1.0.0-rc1` 和 `v1.0.0-rc2` 之间，两个版本的程序代码相同）', '这一版本身在发布前没有在任何真实服务器上跑过', '这次发布前 CI 通过的只有离线测试', 'CI 通过不是真实 QQ 验收', '没有 systemd 用户服务', '不说明是谁构建的',
    // Layout 2: what ran on a real server (one install, two upgrades, 2026-12-17) and what did not, where things go,
    // how to upgrade, and how to come from a layout 1 directory.
    '那一套做法已经整块换掉，不算新布局的验证', '新布局在真实服务器上装过一次（2026-12-17，`v1.0.0-rc3`，一次样本，只在测试群里）：用安装脚本安装、`clo move` 导入、装成用户服务、live、连上 QQ，`clo doctor` 全部通过',
    '新布局的 `clo upgrade` 在真实服务器上跑过两次（2026-12-17，`v1.0.0-rc3` 升到 `v1.0.0-rc4`，再升到 `v1.0.0`，各一次样本；`v1.0.0` 的程序和 `v1.0.0-rc4` 相同）', '升级后模式、身份确认、D3 和告知都保留，`clo doctor` 全部通过，升级命令本身的输出没有留下',
    '`clo upgrade` 的 `--rollback`、`--prune`、`--continue`、`--abort` 和 `clo uninstall` 在新布局下还没有在真实服务器上跑过', '`~/.local/share/clo-qq/releases/clo-server-<版本>/`', '`~/.local/share/clo-qq/current`', '`~/.config/clo-qq/`', '`~/.local/state/clo-qq/`', '`~/.local/bin/clo`',
    '`XDG_DATA_HOME`、`XDG_CONFIG_HOME`、`XDG_STATE_HOME`', '\n```bash\nclo upgrade\n```\n', '\n```bash\nclo upgrade --rollback\n```\n', '升级不是自动的', '旧目录里的 `bin/clo upgrade` 到不了这一版', '`bin/clo move export`', '`clo move import <包目录>`', '`clo install --move`', '告知、D3 和身份确认要重新做', '这条路在真实服务器上走过一次（2026-12-17，一次样本，从 `v1.0.0-rc2` 的目录搬到 `v1.0.0-rc3`）', '这一点是部署者事后回忆的，导出和导入时的输出没有留下；此外是离线测试']) {
    assert.ok(notes.includes(part), part);
  }
  assert.doesNotMatch(notes, /已完成部署|已观察|已验证|\|\s*(bash|sh)\b|预发布|&&|cd clo-server|解开到/);
  assert.match('curl https://x | bash', /\|\s*(bash|sh)\b/, 'positive control: a download piped to a shell would be caught');

  // A pre-release (-rcN): the same tarball bytes but for the version, the installer names the rc, and the notes give
  // the address with the tag in it, never latest/download as the way to get it.
  const rc = buildRelease({ repo, out: join(base, 'out-assets-rc'), version: 'v1.0.0-rc1', assets: slug, env: toolEnv() });
  assert.equal(rc.prerelease, true);
  assert.equal(rc.name, 'clo-server-v1.0.0-rc1');
  assert.deepEqual(readdirSync(join(base, 'out-assets-rc')).sort(), [ASSET_INSTALLER, 'clo-server-v1.0.0-rc1', ASSET_TARBALL, `${ASSET_TARBALL}.sha256`, ASSET_NOTES].sort());
  assert.ok(readFileSync(rc.installer, 'utf8').split('\n').includes("CLO_VERSION_DEFAULT='v1.0.0-rc1'"));
  const rcNotes = readFileSync(rc.notes, 'utf8');
  for (const part of ['- 版本：v1.0.0-rc1', rc.commit, rc.sha256, `\n\`\`\`bash\ncurl -fsSLO https://github.com/${slug}/releases/download/v1.0.0-rc1/${ASSET_INSTALLER}\n\`\`\`\n\n\`\`\`bash\nbash ${ASSET_INSTALLER}\n\`\`\`\n`,
    '**这是预发布（v1.0.0-rc1）。**', '它不是“最新发布”', '返回 404', '这一版的安装脚本装的是这一版（v1.0.0-rc1）', '真实群的验收没有做完', '旧布局（程序、配置和状态在同一个 `clo-server-<版本>/` 目录里）在一台真实服务器上跑过一次，只在测试群里（2026-12-15，一次样本）', '旧布局的 `clo upgrade` 在那台服务器上跑过两次升级和一次回滚（`v1.0.0-rc1` 和 `v1.0.0-rc2` 之间，两个版本的程序代码相同）', '这一版本身在发布前没有在任何真实服务器上跑过', '这次发布前 CI 通过的只有离线测试', 'CI 通过不是真实 QQ 验收',
    '新布局在真实服务器上装过一次（2026-12-17，`v1.0.0-rc3`，一次样本，只在测试群里）：用安装脚本安装、`clo move` 导入、装成用户服务、live、连上 QQ，`clo doctor` 全部通过', '新布局的 `clo upgrade` 在真实服务器上跑过两次（2026-12-17，`v1.0.0-rc3` 升到 `v1.0.0-rc4`，再升到 `v1.0.0`，各一次样本；`v1.0.0` 的程序和 `v1.0.0-rc4` 相同）', '`clo upgrade` 的 `--rollback`、`--prune`、`--continue`、`--abort` 和 `clo uninstall` 在新布局下还没有在真实服务器上跑过', '\n```bash\nclo upgrade\n```\n', '旧目录里的 `bin/clo upgrade` 到不了这一版']) {
    assert.ok(rcNotes.includes(part), part);
  }
  assert.doesNotMatch(rcNotes, /curl[^\n]*latest\/download|已完成部署|已观察|\|\s*(bash|sh)\b|&&/);
  assert.match(notes, /curl[^\n]*latest\/download/, 'positive control: the final notes do use latest/download');

  // Without a version: the same fixed names, the commit in the directory name, no notes, and no version in the installer.
  const dev = buildRelease({ repo, out: join(base, 'out-assets-dev'), assets: slug, env: toolEnv() });
  assert.ok(readFileSync(dev.installer, 'utf8').split('\n').includes("CLO_VERSION_DEFAULT=''"));
  assert.equal(dev.name, built.name);
  assert.equal(dev.notes, null);
  assert.deepEqual(readdirSync(join(base, 'out-assets-dev')).sort(), [ASSET_INSTALLER, built.name, ASSET_TARBALL, `${ASSET_TARBALL}.sha256`].sort());
  assert.notEqual(dev.sha256, built.sha256, 'the marker names the repository, so the bytes differ from a build without --assets');
  assert.deepEqual(dev.files, built.files);

  // An existing asset is never replaced.
  rmSync(a.dir, { recursive: true });
  assert.throws(() => buildRelease({ repo, out, version: 'v1.2.3', assets: slug, env: toolEnv() }), /已经存在/);
  assert.equal(check().status, 0, 'the earlier assets are left as they were');
  writeFileSync(a.tarball, 'changed');
  assert.notEqual(check().status, 0, 'control: a changed tarball fails sha256sum -c');
});

test('a symlink never ships: a committed link, a tracked file turned into a link, and a linked module are refused', { skip: LINUX_ONLY }, () => {
  const linkRepo = join(base, 'links');
  cpSync(repo, linkRepo, { recursive: true });
  // A fake secret outside git, and a committed link to it under an innocent name.
  writeFileSync(join(linkRepo, '.env'), 'CLO_QQ_APP_SECRET=FAKE-LINKED-SECRET\n');
  symlinkSync('../.env', join(linkRepo, 'policy', 'extra.txt'));
  gitIn(linkRepo, 'add', 'policy/extra.txt');
  gitIn(linkRepo, 'commit', '-q', '-m', 'link');
  const out = join(base, 'out-links');
  assert.throws(() => buildRelease({ repo: linkRepo, out, env: toolEnv() }), /policy\/extra\.txt/);
  assert.equal(existsSync(out), false, 'nothing was written');
  gitIn(linkRepo, 'rm', '-q', 'policy/extra.txt');
  gitIn(linkRepo, 'commit', '-q', '-m', 'unlink');
  const ok = buildRelease({ repo: linkRepo, out, env: toolEnv() });
  assert.ok(!ok.files.includes('policy/extra.txt'), 'control: without the link it builds');
  for (const f of walk(ok.dir)) assert.ok(!readFileSync(join(ok.dir, f), 'utf8').includes('FAKE-LINKED-SECRET'), f);

  // A tracked plain file replaced by a link in the working tree only (the index still says 100644).
  const policyFile = readdirSync(join(linkRepo, 'policy')).find((n) => n.endsWith('.json'));
  rmSync(join(linkRepo, 'policy', policyFile));
  symlinkSync('../.env', join(linkRepo, 'policy', policyFile));
  assert.throws(() => buildRelease({ repo: linkRepo, out: join(base, 'out-links2'), env: toolEnv() }), /不是普通文件/);
  assert.equal(existsSync(join(base, 'out-links2')), false);

  // The import walk refuses a module that is a link.
  const tree = mkdtempSync(join(tmpdir(), 'clo-walk-link-'));
  try {
    mkdirSync(join(tree, 'src', 'cli'), { recursive: true });
    writeFileSync(join(tree, 'real.mjs'), 'export const x = 1;\n');
    writeFileSync(join(tree, 'src', 'cli', 'clo.mjs'), "import './b.mjs';\n");
    symlinkSync('../../real.mjs', join(tree, 'src', 'cli', 'b.mjs'));
    assert.throws(() => importClosure(tree, ['src/cli/clo.mjs']), /b\.mjs 不是普通文件/);
    rmSync(join(tree, 'src', 'cli', 'b.mjs'));
    writeFileSync(join(tree, 'src', 'cli', 'b.mjs'), 'export const y = 2;\n');
    assert.deepEqual(importClosure(tree, ['src/cli/clo.mjs']).files, ['src/cli/b.mjs', 'src/cli/clo.mjs'], 'control: a plain module walks');
  } finally {
    rmSync(tree, { recursive: true, force: true });
  }
});

test('the import walk follows every form of import, and fails on OpenClaw, a computed import or a file outside the own runtime', () => {
  const tree = mkdtempSync(join(tmpdir(), 'clo-walk-'));
  try {
    const put = (f, text) => {
      mkdirSync(dirname(join(tree, f)), { recursive: true });
      writeFileSync(join(tree, f), text);
    };
    put('src/cli/clo.mjs', "import { a } from './a.mjs';\nexport * from './b.mjs';\nimport './c.mjs';\nconst F = new URL('./filter.mjs', import.meta.url);\n// import('openclaw/in-a-comment')\nimport { x } from 'node:fs';\n");
    put('src/cli/a.mjs', "const m = await import('../clo-plugin/lib/core/d.js');\nimport { Q } from '@tencent-connect/qqbot-nodejs';\n");
    for (const f of ['src/cli/b.mjs', 'src/cli/c.mjs', 'src/cli/filter.mjs', 'src/clo-plugin/lib/core/d.js']) put(f, 'export {};\n');
    put('src/bot/main.mjs', 'export {};\n');
    const c = importClosure(tree);
    assert.deepEqual(c.files, ['src/bot/main.mjs', 'src/cli/a.mjs', 'src/cli/b.mjs', 'src/cli/c.mjs', 'src/cli/clo.mjs', 'src/cli/filter.mjs', 'src/clo-plugin/lib/core/d.js']);
    assert.deepEqual(c.externals, ['@tencent-connect/qqbot-nodejs', 'node:fs']);

    put('src/bot/main.mjs', "const h = await import('openclaw/plugin-sdk');\n");
    assert.throws(() => importClosure(tree), /openclaw\/plugin-sdk/);
    put('src/bot/main.mjs', "import x from 'openclaw';\n");
    assert.throws(() => importClosure(tree), /openclaw/);
    put('src/bot/main.mjs', 'const name = "x"; await import(name);\n');
    assert.throws(() => importClosure(tree), /动态 import/);
    put('src/bot/main.mjs', "import '../tools/helper.mjs';\n");
    put('src/tools/helper.mjs', 'export {};\n');
    assert.throws(() => importClosure(tree), /tools\/helper\.mjs/, 'a tool');
    put('src/bot/main.mjs', 'export {};\n');
    assert.equal(importClosure(tree).files.length, 7, 'control: back to the clean tree');
  } finally {
    rmSync(tree, { recursive: true, force: true });
  }
  assert.deepEqual(specifiersOf("export { a, b } from './x.js';\nimport {\n  c,\n} from './y.js';"), ['./x.js', './y.js'], 'multi-line imports');
});

test("the real own runtime's walk: the channel and the core, no OpenClaw import, nothing outside the own runtime", () => {
  const c = importClosure(ROOT);
  assert.ok(c.files.includes('src/clo-plugin/lib/channels/qq/connection.js'), 'positive control: the walk reaches the channel');
  assert.ok(c.files.includes('src/clo-plugin/lib/core/gate.js'), 'positive control: and the core');
  assert.ok(!c.files.some((f) => f.startsWith('src/tools/') || f.startsWith('tests/')));
  assert.ok(c.externals.every((e) => e.startsWith('node:') || e === '@tencent-connect/qqbot-nodejs'), c.externals.join(','));
  // No source file of the project names the OpenClaw package in an import. A tree that does fails the walk (the
  // test above plants one: control).
  const all = [...walk(join(ROOT, 'src'))].filter((f) => /\.m?js$/.test(f));
  assert.ok(all.length > 40, 'positive control: the source tree was read');
  for (const f of all) assert.doesNotMatch(readFileSync(join(ROOT, 'src', f), 'utf8'), /(?:from|import\()\s*['"]openclaw(?:\/|['"])/, f);
});

// Files the shipped code names by path rather than by import. Each one either ships or sits on a path the server
// layout skips (doctor.mjs: claude_md_baseline and gitignore; layout.mjs only asks whether scripts
// exists). The skips themselves are tested in server-layout.test.mjs.
const SKIPPED_IN_SERVER = new Set([
  'src/cli/doctor.mjs:CLAUDE.md', 'src/cli/doctor.mjs:tests', 'src/cli/doctor.mjs:.gitignore', 'src/cli/layout.mjs:scripts',
]);
test('no shipped file reads a file the release lacks, outside the paths the server layout skips', { skip: LINUX_ONLY }, () => {
  const shipped = new Set(walk(built.dir));
  const found = [];
  for (const f of [...shipped].filter((x) => /\.(m?js)$/.test(x))) {
    const text = readFileSync(join(built.dir, f), 'utf8');
    for (const m of text.matchAll(/new URL\(\s*(['"])(\.{1,2}\/[^'"]+)\1\s*,\s*import\.meta\.url/g)) {
      const target = join(dirname(f), m[2]).replaceAll('\\', '/');
      if (!shipped.has(target)) found.push(`${f}: new URL ${m[2]}`);
    }
    for (const m of text.matchAll(/\bjoin\([^)\n]*?'(tests|docs|runtime-lock|scripts|CLAUDE\.md|DECISIONS\.md|\.gitignore|server)'/g)) {
      if (!SKIPPED_IN_SERVER.has(`${f}:${m[1]}`)) found.push(`${f}: ${m[1]}`);
    }
  }
  assert.deepEqual(found, []);
  // Positive control: the scan finds the known sites in the shipped doctor.
  const doctor = readFileSync(join(built.dir, 'src', 'cli', 'doctor.mjs'), 'utf8');
  assert.match(doctor, /join\([^)\n]*?'CLAUDE\.md'/);
  assert.match(doctor, /join\([^)\n]*?'tests'/);
});

test('the package lock holds the SDK and ws only, matching versions.lock.json', () => {
  const lock = JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8'));
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const versions = JSON.parse(readFileSync(join(ROOT, 'versions.lock.json'), 'utf8').replace(/^﻿/, ''));
  checkPackageLock(lock, pkg, versions);
  const extra = structuredClone(lock);
  extra.packages['node_modules/openclaw'] = { version: '1.0.0' };
  assert.throws(() => checkPackageLock(extra, pkg, versions), /包不对/);
  const dev = structuredClone(lock);
  dev.packages['node_modules/ws'].dev = true;
  assert.throws(() => checkPackageLock(dev, pkg, versions), /不是普通依赖/);
  assert.throws(() => checkPackageLock(lock, { ...pkg, devDependencies: { x: '1' } }, versions), /devDependencies/);
  const moved = structuredClone(versions);
  moved.npm['@tencent-connect/qqbot-nodejs'].integrity = 'sha512-other';
  assert.throws(() => checkPackageLock(lock, pkg, moved), /不一致/);
});

test('the built console runs in the server layout and refuses a config that names openclaw, with and without the marker', { timeout: 120000, skip: LINUX_ONLY }, () => {
  const rel = join(base, 'run-copy');
  cpSync(built.dir, rel, { recursive: true });
  // The SDK, as npm ci --omit=dev would put it there; only the console's imports need it here.
  cpSync(join(ROOT, 'node_modules'), join(rel, 'node_modules'), { recursive: true });
  const troot = join(base, 'troot');
  mkdirSync(troot);
  const cfg = JSON.parse(readFileSync(join(rel, 'config.example.json'), 'utf8'));
  writeFileSync(join(troot, 'versions.lock.json'), readFileSync(join(rel, 'versions.lock.json')));
  const doctor = () => {
    const r = spawnSync(NODE, [join(rel, 'src', 'cli', 'clo.mjs'), 'doctor', '--config-only', '--json'], { cwd: troot, env: cleanChildEnv({ CLO_TEST_ROOT: troot }), encoding: 'utf8' });
    return JSON.parse(r.stdout);
  };
  const check = (report, id) => report.checks.find((c) => c.id === id);

  writeFileSync(join(troot, 'config.json'), JSON.stringify({ ...cfg, runtime: 'own' }, null, 2));
  const own = doctor();
  assert.equal(own.layout, 'server');
  assert.equal(check(own, 'config_valid').ok, true, 'control: own passes');

  writeFileSync(join(troot, 'config.json'), JSON.stringify({ ...cfg, runtime: 'openclaw' }, null, 2));
  const host = doctor();
  assert.equal(host.layout, 'server');
  assert.equal(check(host, 'config_valid').ok, false);
  assert.equal(host.ok, false);

  rmSync(join(rel, SERVER_MARKER));
  const unmarked = doctor();
  assert.equal(unmarked.layout, 'server', 'no scripts/: still the server layout');
  assert.equal(check(unmarked, 'config_valid').ok, false);
});

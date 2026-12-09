// Builds the server release: a self-contained directory and a .tar.gz with only what the own runtime needs, on the
// system Node. Offline: it reads the repository and runs git and tar, nothing else. Linux only (GNU tar).
//   node src/tools/release-server.mjs [--out <dir>] [--repo <dir>]
// Only tracked files are shipped, so a filled-in group notice or a local override with real IDs never leaves the
// machine. The source files are the working tree's (a dirty tree is marked as such in clo-server.json).
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { MANIFEST_FILE } from '../cli/doctor.mjs';
import { NODE_ENGINES, SERVER_MARKER } from '../cli/layout.mjs';
import { isEntryPath } from '../cli/platform.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(HERE, '..', '..');

// The own runtime: the console and the bot. Everything they import is walked from here.
export const ENTRIES = Object.freeze(['src/cli/clo.mjs', 'src/bot/main.mjs']);
// What the walk may reach. A file outside it (a test helper, a tool, the OpenClaw plugin entry) fails the build.
const CLOSURE_ALLOW = /^src\/(cli\/[^/]+\.mjs|bot\/[^/]+\.mjs|clo-plugin\/lib\/(core\/.+\.js|channels\/qq\/[^/]+\.js))$/;
// The OpenClaw side of the channel. The own runtime never imports these; one in the walk means it now would.
const HOST_ONLY = Object.freeze(['src/clo-plugin/index.js', 'src/clo-plugin/openclaw.plugin.json', 'src/clo-plugin/package.json', 'src/clo-plugin/lib/channels/qq/dispatch.js', 'src/clo-plugin/lib/channels/qq/hooks.js', 'src/clo-plugin/lib/channels/qq/services.js', 'src/clo-plugin/lib/channels/qq/tools.js']);
// The only packages the shipped code may import. OpenClaw is not one of them.
export const SDK = '@tencent-connect/qqbot-nodejs';
const externalAllowed = (spec) => spec.startsWith('node:') || spec === SDK || spec.startsWith(`${SDK}/`);
// Copied as they are. persona/ and policy/ go whole (tracked files only, no dotfiles).
const FIXED_FILES = Object.freeze(['.env.example', 'package.json', 'package-lock.json', 'versions.lock.json', 'LICENSE', 'README.md']);
const WHOLE_DIRS = Object.freeze(['persona', 'policy']);
const LAUNCHER = Object.freeze({ from: 'server/bin/clo', to: 'bin/clo' });
const CONFIG_TEMPLATE = 'config.example.json';
// Never in a release, whatever the lists above say. Checked on the final list as a second guard.
export const NEVER_SHIPPED = Object.freeze([
  /^(tests|docs|scripts|runtime-lock|src\/tools|\.runtime|captures|\.private|node_modules|dist|\.github|\.claude|server)\//,
  /^(CLAUDE|DECISIONS|DEPLOYMENT)\.md$/,
  /^\.env(?!\.example$)(\..*)?$/,
  /^config\.json$/,
  // The moved-out lock of clo move export: it belongs to the directory that exported, never to a release.
  /^clo-moved-out\.json$/,
  /\.jsonl$/,
  /\.log$/,
  /(^|\/)\.git(\/|$)/,
]);
// The package lock may hold the SDK and its one dependency and nothing else: npm ci --omit=dev on the server installs
// exactly these.
const LOCK_PACKAGES = Object.freeze(['', `node_modules/${SDK}`, 'node_modules/ws']);

export class ReleaseError extends Error {}

const TOOL_ENV = (env) => ({ PATH: env.PATH ?? '/usr/bin:/bin', LC_ALL: 'C', ...(env.HOME ? { HOME: env.HOME } : {}) });

function runTool(cmd, args, { cwd, env = process.env, input, maxBuffer = 256 * 1024 * 1024 } = {}) {
  const r = spawnSync(cmd, args, { cwd, env: TOOL_ENV(env), input, maxBuffer, windowsHide: true });
  if (r.error) throw new ReleaseError(`${cmd} 运行不了（${r.error.code ?? r.error.message}）。`);
  if (r.status !== 0) throw new ReleaseError(`${cmd} ${args[0]} 失败（退出码 ${r.status}）：${String(r.stderr ?? '').trim().slice(0, 300)}`);
  return r.stdout;
}

const git = (repo, args, env) => runTool('git', ['-C', repo, ...args], { env });

// A source must be a plain file inside the repository: a symlink (or a path through a linked directory) would carry
// whatever it points at, a .env for example, into the release under an innocent name.
function readPlainFile(repo, rel) {
  const abs = join(repo, ...rel.split('/'));
  let st;
  try {
    st = lstatSync(abs);
  } catch {
    throw new ReleaseError(`找不到 ${rel}。`);
  }
  if (!st.isFile()) throw new ReleaseError(`${rel} 不是普通文件（符号链接或别的类型），不打包。`);
  if (realpathSync(abs) !== join(realpathSync(repo), ...rel.split('/'))) throw new ReleaseError(`${rel} 经过符号链接指到别处，不打包。`);
  return readFileSync(abs);
}

// Comments are dropped first, so a comment naming import('x') is not an import. Only whole-line // comments and
// /* */ blocks: a // inside a string (a URL) stays.
function stripComments(code) {
  return code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

// The specifiers one module names: static imports and re-exports, literal dynamic imports, and files it reaches by
// new URL('./x', import.meta.url). A dynamic import that is not a plain literal cannot be followed and fails.
export function specifiersOf(code, file = '<source>') {
  const text = stripComments(code);
  const found = [];
  for (const m of text.matchAll(/\bfrom\s*(['"])([^'"\n]+)\1/g)) found.push(m[2]);
  for (const m of text.matchAll(/(?:^|[;\s])import\s*(['"])([^'"\n]+)\1/gm)) found.push(m[2]);
  const dynamic = [...text.matchAll(/\bimport\s*\(/g)].length;
  const literal = [...text.matchAll(/\bimport\s*\(\s*(['"`])([^'"`\n$]+)\1\s*\)/g)];
  if (dynamic !== literal.length) throw new ReleaseError(`${file} 有不是固定字符串的动态 import，跟不了。`);
  for (const m of literal) found.push(m[2]);
  for (const m of text.matchAll(/new URL\(\s*(['"])(\.{1,2}\/[^'"\n]+)\1\s*,\s*import\.meta\.url\s*\)/g)) found.push(m[2]);
  return found;
}

// The files the entries reach, as repo-relative POSIX paths, and the external packages they name.
export function importClosure(repo, entries = ENTRIES) {
  const files = new Set();
  const externals = new Set();
  const queue = [...entries];
  while (queue.length) {
    const rel = queue.shift();
    if (files.has(rel)) continue;
    const code = readPlainFile(repo, rel).toString('utf8');
    files.add(rel);
    for (const spec of specifiersOf(code, rel)) {
      if (spec.startsWith('./') || spec.startsWith('../')) {
        const next = posix.normalize(posix.join(posix.dirname(rel), spec));
        if (next.startsWith('../')) throw new ReleaseError(`${rel} 引用了项目之外的 ${spec}。`);
        queue.push(next);
      } else {
        if (!externalAllowed(spec)) throw new ReleaseError(`${rel} 引用了 ${spec}。服务器版只能用 node: 模块和 ${SDK}（不带 OpenClaw）。`);
        externals.add(spec);
      }
    }
  }
  const outside = [...files].filter((f) => !CLOSURE_ALLOW.test(f) || HOST_ONLY.includes(f));
  if (outside.length) throw new ReleaseError(`own 运行时引用了不该发布的文件：${outside.join('、')}。`);
  return { files: [...files].sort(), externals: [...externals].sort() };
}

// config.example.json with its one "runtime": "openclaw" turned into own; every other byte stays.
export function serverConfigTemplate(text) {
  const re = /"runtime": "openclaw"/g;
  const n = [...text.matchAll(re)].length;
  if (n !== 1) throw new ReleaseError(`${CONFIG_TEMPLATE} 里 "runtime": "openclaw" 出现了 ${n} 次，应该正好 1 次。`);
  return text.replace(re, '"runtime": "own"');
}

// The lock must install the SDK and ws only, as runtime dependencies, at the versions versions.lock.json names.
export function checkPackageLock(lock, pkg, versions) {
  const bad = [];
  if (lock.lockfileVersion !== 3) bad.push('lockfileVersion 不是 3');
  const names = Object.keys(lock.packages ?? {}).sort();
  if (JSON.stringify(names) !== JSON.stringify([...LOCK_PACKAGES].sort())) bad.push(`包不对：${names.filter(Boolean).join('、') || '没有'}`);
  for (const [name, entry] of Object.entries(lock.packages ?? {})) {
    if (name && (entry.dev || entry.devOptional || entry.optional)) bad.push(`${name} 不是普通依赖`);
    if (name && entry.hasInstallScript) bad.push(`${name} 有安装脚本`);
  }
  const sdk = lock.packages?.[`node_modules/${SDK}`];
  const want = versions.npm?.[SDK];
  if (!sdk || !want || sdk.version !== want.version || sdk.integrity !== want.integrity) bad.push(`${SDK} 和 versions.lock.json 不一致`);
  if (pkg.devDependencies || lock.packages?.['']?.devDependencies) bad.push('有 devDependencies');
  if (JSON.stringify(Object.keys(pkg.dependencies ?? {})) !== JSON.stringify([SDK])) bad.push('package.json 的依赖不止 SDK');
  if (pkg.scripts) bad.push('package.json 有 scripts');
  if (pkg.engines?.node !== NODE_ENGINES) bad.push(`package.json 的 engines 不是 ${NODE_ENGINES}`);
  if (bad.length) throw new ReleaseError(`package-lock.json 不适合服务器版：${bad.join('；')}。`);
}

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

// The manifest in sha256sum -c format, sorted by path, covering every file but itself.
export function manifestText(entries) {
  return [...entries].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)).map((e) => `${sha256(e.bytes)}  ${e.path}\n`).join('');
}

function parseArgv(argv) {
  const out = { out: null, repo: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if ((a === '--out' || a === '--repo') && argv[i + 1] && !argv[i + 1].startsWith('--')) {
      out[a.slice(2)] = argv[i + 1];
      i += 1;
    } else {
      throw new ReleaseError(`不认识的参数 ${a}。用法：release-server [--out <目录>] [--repo <目录>]`);
    }
  }
  return out;
}

// Returns { name, dir, tarball, sha256, files }. Throws ReleaseError on every refusal, before anything is written.
export function buildRelease({ repo = REPO_ROOT, out = null, env = process.env } = {}) {
  if (process.platform !== 'linux') throw new ReleaseError('打包只支持 Linux（要 GNU tar）。');
  if (!/GNU tar/.test(String(runTool('tar', ['--version'], { env })))) throw new ReleaseError('打包要 GNU tar。');
  repo = resolve(repo);
  let top;
  try {
    top = String(git(repo, ['rev-parse', '--show-toplevel'], env)).trim();
  } catch {
    throw new ReleaseError('这里不是 git 仓库。打包只发布 git 跟踪的文件，没有 git 不打包。');
  }
  if (resolve(top) !== repo) throw new ReleaseError(`--repo 要指向仓库根目录（${top}）。`);
  const commit = String(git(repo, ['rev-parse', 'HEAD'], env)).trim();
  const commitTime = Number(String(git(repo, ['log', '-1', '--format=%ct'], env)).trim());
  if (!/^[0-9a-f]{40,64}$/.test(commit) || !Number.isInteger(commitTime)) throw new ReleaseError('读不出当前提交。');
  const dirty = String(git(repo, ['status', '--porcelain', '--untracked-files=no'], env)).trim() !== '';
  // Mode and path of every tracked file. Only plain files (100644, 100755) may ship: 120000 is a symlink, 160000 a
  // submodule.
  const modes = new Map(String(git(repo, ['ls-files', '-s', '-z'], env)).split('\0').filter(Boolean).map((line) => {
    const tab = line.indexOf('\t');
    return [line.slice(tab + 1), line.slice(0, line.indexOf(' '))];
  }));
  const tracked = new Set(modes.keys());
  // Without --exclude-standard this lists ignored files too: a local file in persona/ or policy/ is never shipped,
  // and its presence stops the build so nobody thinks it was.
  const stray = String(git(repo, ['ls-files', '-z', '--others', '--', ...WHOLE_DIRS], env)).split('\0').filter(Boolean);
  if (stray.length) throw new ReleaseError(`persona/ 或 policy/ 里有没跟踪的文件，不打包：${stray.join('、')}。移走或提交后再试。`);

  const closure = importClosure(repo);
  const sources = [
    ...closure.files.map((f) => ({ from: f, to: f })),
    ...[...tracked].filter((f) => WHOLE_DIRS.some((d) => f.startsWith(`${d}/`)) && !posix.basename(f).startsWith('.')).map((f) => ({ from: f, to: f })),
    ...FIXED_FILES.map((f) => ({ from: f, to: f })),
    { from: CONFIG_TEMPLATE, to: CONFIG_TEMPLATE },
    { ...LAUNCHER },
  ];
  const untracked = sources.filter((s) => !tracked.has(s.from)).map((s) => s.from);
  if (untracked.length) throw new ReleaseError(`这些文件没有被 git 跟踪，不打包：${untracked.join('、')}。`);
  const linked = sources.filter((s) => !['100644', '100755'].includes(modes.get(s.from))).map((s) => s.from);
  if (linked.length) throw new ReleaseError(`这些文件在 git 里不是普通文件（符号链接或子模块），不打包：${linked.join('、')}。`);
  const files = sources.map((s) => {
    let bytes = readPlainFile(repo, s.from);
    if (s.from === CONFIG_TEMPLATE) bytes = Buffer.from(serverConfigTemplate(bytes.toString('utf8')), 'utf8');
    return { path: s.to, bytes, mode: s.to === LAUNCHER.to ? 0o755 : 0o644 };
  });
  checkPackageLock(JSON.parse(readFileSync(join(repo, 'package-lock.json'), 'utf8')), JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')), JSON.parse(readFileSync(join(repo, 'versions.lock.json'), 'utf8').replace(/^﻿/, '')));
  files.push({ path: SERVER_MARKER, bytes: Buffer.from(`${JSON.stringify({ layout: 'server', commit, dirty, engines: NODE_ENGINES }, null, 2)}\n`), mode: 0o644 });
  const banned = files.filter((f) => NEVER_SHIPPED.some((re) => re.test(f.path))).map((f) => f.path);
  if (banned.length) throw new ReleaseError(`清单里有不该发布的文件：${banned.join('、')}。`);
  const paths = files.map((f) => f.path);
  if (new Set(paths).size !== paths.length) throw new ReleaseError('清单里有重复的文件。');
  files.push({ path: MANIFEST_FILE, bytes: Buffer.from(manifestText(files)), mode: 0o644 });

  const name = `clo-server-${commit.slice(0, 7)}${dirty ? '-dirty' : ''}`;
  const outDir = resolve(out ?? join(repo, 'dist'));
  const dir = join(outDir, name);
  const tarball = join(outDir, `${name}.tar.gz`);
  for (const p of [dir, tarball, `${tarball}.sha256`]) {
    if (existsSync(p)) throw new ReleaseError(`${p} 已经存在，不覆盖。换一个 --out 或先移走它。`);
  }

  mkdirSync(outDir, { recursive: true });
  mkdirSync(dir, { mode: 0o755 });
  chmodSync(dir, 0o755);
  try {
    for (const f of files) {
      const abs = join(dir, ...f.path.split('/'));
      const parts = f.path.split('/').slice(0, -1);
      for (let i = 1; i <= parts.length; i += 1) {
        const d = join(dir, ...parts.slice(0, i));
        if (!existsSync(d)) {
          mkdirSync(d);
          chmodSync(d, 0o755);
        }
      }
      writeFileSync(abs, f.bytes);
      chmodSync(abs, f.mode);
    }
    // Deterministic: sorted names, root owner, the commit's time, and gzip without a name or time in its header.
    const tar = runTool('tar', ['--sort=name', '--format=gnu', '--owner=0', '--group=0', '--numeric-owner', `--mtime=@${commitTime}`, '-C', outDir, '-cf', '-', name], { env });
    const gz = gzipSync(tar, { level: 9 });
    writeFileSync(tarball, gz, { mode: 0o644 });
    const sum = sha256(gz);
    writeFileSync(`${tarball}.sha256`, `${sum}  ${name}.tar.gz\n`, { mode: 0o644 });
    return { name, dir, tarball, sha256: sum, commit, dirty, files: files.map((f) => f.path).sort(), externals: closure.externals };
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    rmSync(tarball, { force: true });
    rmSync(`${tarball}.sha256`, { force: true });
    throw e;
  }
}

export function main(argv = process.argv.slice(2), { out = (s) => process.stdout.write(`${s}\n`), err = (s) => process.stderr.write(`${s}\n`), env = process.env } = {}) {
  try {
    const args = parseArgv(argv);
    const r = buildRelease({ repo: args.repo ?? REPO_ROOT, out: args.out, env });
    out(`服务器版已打包：${r.dir}`);
    out(`压缩包：${r.tarball}`);
    out(`sha256：${r.sha256}`);
    out(`${r.files.length} 个文件${r.dirty ? '；工作区有未提交的改动，已在 clo-server.json 里标为 dirty' : ''}。`);
    out('这只是离线打包，没有在真实服务器上跑过。');
    return 0;
  } catch (e) {
    if (e instanceof ReleaseError) {
      err(`不打包：${e.message}`);
      return 2;
    }
    err(`打包内部错误：${e?.message ?? e}`);
    return 3;
  }
}

if (isEntryPath(process.argv[1], import.meta.url)) process.exitCode = main();

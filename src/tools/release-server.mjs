// Builds the server release: a self-contained directory and a .tar.gz with only what the own runtime needs, on the
// system Node. Offline: it reads the repository and runs git and tar, nothing else. Linux only (GNU tar).
//   node src/tools/release-server.mjs [--out <dir>] [--repo <dir>] [--version <vX.Y.Z[-rcN]>] [--assets <owner/name>]
// Only tracked files are shipped, so a filled-in group notice or a local override with real IDs never leaves the
// machine. The source files are the working tree's (a dirty tree is marked as such in clo-server.json).
// --version names the release: the directory is clo-server-<version>, clo-server.json records it, and a dirty tree is
// refused, since a published release must be a commit. --assets writes what a GitHub release of that repository
// carries, under names that do not change between releases: the tarball as clo-server.tar.gz with its .sha256, the
// installer as clo-server-install.sh with the repository and (with --version) the version written into it, and with
// --version the release notes. The installer of a release therefore downloads that same release unless it is told
// otherwise. A version vX.Y.Z-rcN is a pre-release: GitHub's .../releases/latest/download/<name> never serves it, so
// its notes give the address with the tag in it. Nothing is uploaded here; .github/workflows/release.yml does that.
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
// What the walk may reach. A file outside it (a test helper, a tool) fails the build.
const CLOSURE_ALLOW = /^src\/(cli\/[^/]+\.mjs|bot\/[^/]+\.mjs|clo-plugin\/lib\/(core\/.+\.js|channels\/qq\/[^/]+\.js))$/;
// The only packages the shipped code may import.
export const SDK = '@tencent-connect/qqbot-nodejs';
const externalAllowed = (spec) => spec.startsWith('node:') || spec === SDK || spec.startsWith(`${SDK}/`);
// Copied as they are. persona/ and policy/ go whole (tracked files only, no dotfiles).
const FIXED_FILES = Object.freeze(['.env.example', 'package.json', 'package-lock.json', 'versions.lock.json', 'LICENSE', 'README.md']);
const WHOLE_DIRS = Object.freeze(['persona', 'policy']);
const LAUNCHER = Object.freeze({ from: 'server/bin/clo', to: 'bin/clo' });
const CONFIG_TEMPLATE = 'config.example.json';
// A release tag: vMAJOR.MINOR.PATCH for a final release, the same with -rcN (N a positive integer, no dot) for a
// pre-release, and nothing else. No leading zeros. The workflow and server/install.sh use the same pattern.
export const VERSION_RE = /^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-rc[1-9][0-9]*)?$/;
// A pre-release is a valid version with the -rcN suffix. The workflow publishes it with gh release create --prerelease.
export const isPrerelease = (version) => VERSION_RE.test(String(version ?? '')) && /-rc[1-9][0-9]*$/.test(String(version));
// owner/name on GitHub, as server/install.sh accepts it.
export const GITHUB_REPO_RE = /^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9._-]+$/;
// The release assets. server/install.sh downloads the first two by these names.
export const ASSET_TARBALL = 'clo-server.tar.gz';
export const ASSET_INSTALLER = 'clo-server-install.sh';
export const ASSET_NOTES = 'release-notes.md';
// The installer is tracked, and goes out as an asset with these lines filled in: the repository always, the version
// when the build has one. The tracked file is also shipped inside the tarball, byte for byte and unstamped, as
// bin/clo-server-install.sh: bin/clo upgrade runs that copy to download and check the next release, so an upgrade is
// verified by the same code as a first install. The repository it downloads from is in clo-server.json ("repo").
const INSTALLER_SOURCE = 'server/install.sh';
export const SHIPPED_INSTALLER = Object.freeze({ from: INSTALLER_SOURCE, to: 'bin/clo-server-install.sh' });
const INSTALLER_REPO_LINE = "CLO_REPO_DEFAULT=''";
const INSTALLER_VERSION_LINE = "CLO_VERSION_DEFAULT=''";
// Never in a release, whatever the lists above say. Checked on the final list as a second guard.
export const NEVER_SHIPPED = Object.freeze([
  /^(tests|docs|scripts|runtime-lock|src\/tools|\.runtime|captures|\.private|node_modules|dist|\.github|\.claude|server)\//,
  /^(CLAUDE|DECISIONS|DEPLOYMENT)\.md$/,
  /^\.env(?!\.example$)(\..*)?$/,
  /^config\.json$/,
  // The moved-out lock of clo move export: it belongs to the directory that exported, never to a release.
  /^clo-moved-out\.json$/,
  // Written by the installer after npm ci, never shipped: it lists what npm ci left on that machine.
  /^NODE_MODULES\.sha256$/,
  /\.jsonl$/,
  /\.log$/,
  /(^|\/)\.git(\/|$)/,
]);
// The package lock may hold the SDK and its one dependency and nothing else: npm ci --omit=dev on the server installs
// exactly these.
const LOCK_PACKAGES = Object.freeze(['', `node_modules/${SDK}`, 'node_modules/ws']);

export class ReleaseError extends Error {}

const VERSION_HELP = '--version 要写成 v1.0.0（正式发布）或 v1.0.0-rc1（预发布）这样，别的都不接受（v1.0.0-rc.1、v1.0.0-beta、v1.0 都不行）。';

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
        if (!externalAllowed(spec)) throw new ReleaseError(`${rel} 引用了 ${spec}。服务器版只能用 node: 模块和 ${SDK}。`);
        externals.add(spec);
      }
    }
  }
  const outside = [...files].filter((f) => !CLOSURE_ALLOW.test(f));
  if (outside.length) throw new ReleaseError(`own 运行时引用了不该发布的文件：${outside.join('、')}。`);
  return { files: [...files].sort(), externals: [...externals].sort() };
}

// config.example.json goes out byte for byte. There is one runtime, and a template that names none runs on it; a
// template that names any other would ship a config the release refuses, so the build stops.
export function serverConfigTemplate(text) {
  let cfg;
  try {
    cfg = JSON.parse(text);
  } catch {
    throw new ReleaseError(`${CONFIG_TEMPLATE} 不是合法的 JSON。`);
  }
  if (cfg === null || typeof cfg !== 'object' || Array.isArray(cfg)) throw new ReleaseError(`${CONFIG_TEMPLATE} 不是一个 JSON 对象。`);
  if (cfg.runtime !== undefined && cfg.runtime !== 'own') throw new ReleaseError(`${CONFIG_TEMPLATE} 的 "runtime" 写着 ${JSON.stringify(cfg.runtime)}。这一版只有 own 运行时：删掉这一行，或写 "own"。`);
  return text;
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

export function parseArgv(argv) {
  const out = { out: null, repo: null, version: null, assets: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (['--out', '--repo', '--version', '--assets'].includes(a) && argv[i + 1] && !argv[i + 1].startsWith('--')) {
      out[a.slice(2)] = argv[i + 1];
      i += 1;
    } else {
      throw new ReleaseError(`不认识的参数 ${a}。用法：release-server [--out <目录>] [--repo <目录>] [--version <vX.Y.Z[-rcN]>] [--assets <owner/name>]`);
    }
  }
  return out;
}

// server/install.sh with the repository it downloads from written in and, when the build has a version, that version:
// the installer of a release then downloads the tarball of the same release. Each line must be there exactly once;
// without a version the version line stays empty.
export function stampInstaller(text, githubRepo, version = null) {
  if (!GITHUB_REPO_RE.test(String(githubRepo ?? ''))) throw new ReleaseError('--assets 要写成 owner/name。');
  if (version !== null && !VERSION_RE.test(String(version))) throw new ReleaseError(VERSION_HELP);
  const lines = text.split('\n');
  for (const [line, value] of [[INSTALLER_REPO_LINE, githubRepo], [INSTALLER_VERSION_LINE, version]]) {
    const at = lines.flatMap((l, i) => (l === line ? [i] : []));
    if (at.length !== 1) throw new ReleaseError(`${INSTALLER_SOURCE} 里 ${line} 这一行出现了 ${at.length} 次，应该正好 1 次。`);
    if (value !== null) lines[at[0]] = `${line.slice(0, -2)}'${value}'`;
  }
  return lines.join('\n');
}

// The release notes, in Chinese. They carry the status (what was and was not tested) for every release, and the
// install commands: a final release is reached through latest/download, a pre-release (-rcN) only through the address
// with its tag, because GitHub's latest never is a pre-release. Either way the installer installs its own version.
export function releaseNotes({ version, commit, sha256: sum, githubRepo }) {
  const base = `https://github.com/${githubRepo}/releases`;
  const pre = isPrerelease(version);
  const url = pre ? `${base}/download/${version}/${ASSET_INSTALLER}` : `${base}/latest/download/${ASSET_INSTALLER}`;
  return [
    `- 版本：${version}`,
    `- 提交：${commit}`,
    `- ${ASSET_TARBALL} 的 sha256：${sum}`,
    '',
    '**状态：真实群的验收没有做完。安装、搬迁和升级在真实服务器上跑到哪一步：旧布局（程序、配置和状态在同一个 `clo-server-<版本>/` 目录里）在一台真实服务器上跑过一次，只在测试群里（2026-12-15，一次样本），旧布局的 `clo upgrade` 在那台服务器上跑过两次升级和一次回滚（`v1.0.0-rc1` 和 `v1.0.0-rc2` 之间，两个版本的程序代码相同）；那一套做法已经整块换掉，不算新布局的验证。这一版用新布局（见下）。新布局在真实服务器上装过一次（2026-12-17，`v1.0.0-rc3`，一次样本，只在测试群里）：用安装脚本安装、`clo move` 导入、装成用户服务、live、连上 QQ，`clo doctor` 全部通过。新布局的 `clo upgrade` 在真实服务器上跑过两次（2026-12-17，`v1.0.0-rc3` 升到 `v1.0.0-rc4`，再升到 `v1.0.0`，各一次样本；`v1.0.0` 的程序和 `v1.0.0-rc4` 相同）：升级后模式、身份确认、D3 和告知都保留，`clo doctor` 全部通过，升级命令本身的输出没有留下。`clo upgrade` 的 `--rollback`、`--prune`、`--continue`、`--abort` 和 `clo uninstall` 在新布局下还没有在真实服务器上跑过。这一版本身在发布前没有在任何真实服务器上跑过。这不是真实 QQ 验收。** 这次发布前 CI 通过的只有离线测试（模拟的 QQ 和模型），和一次 Debian 12 容器里的安装检查（校验、解包、`npm ci`、建目录和链接、`clo apply` 和 `clo doctor`；没有 systemd 用户服务，没有 linger，没有连接真实 QQ）。CI 通过不是真实 QQ 验收。',
    '',
    '安装：先自己装好 Node 24（`>=24.22.1 <25`），用普通用户（不是 root）运行：',
    '',
    '```bash',
    `curl -fsSLO ${url}`,
    '```',
    '',
    '```bash',
    `bash ${ASSET_INSTALLER}`,
    '```',
    '',
    ...(pre
      ? [`**这是预发布（${version}）。** 它不是“最新发布”：\`${base}/latest/download/…\` 不会给出这一版（还没有正式发布时那个地址返回 404），所以上面用的是带版本号的地址。`]
      : [`上面的地址总是给出最新的正式发布；在这一版还是最新的时候，它给出的就是这一版。之后要固定装这一版，把地址里的 \`latest/download\` 换成 \`download/${version}\`。`]),
    '',
    `这一版的安装脚本装的是这一版（${version}），不是当时最新的。要装别的版本，在后面加 \`--version <标签>\`；要装最新的正式发布，加 \`--latest\`。脚本下载 \`${ASSET_TARBALL}\` 和它的 \`.sha256\`，核对后解开，运行 \`npm ci --omit=dev --ignore-scripts\`，然后打印接下来要你自己做的步骤（填 \`.env\` 和 \`config.json\` 等）。它不启动机器人，不运行 sudo，不改 shell 配置，不读也不写任何密钥。`,
    '',
    '装在哪里（位置是固定的，一个用户只装一份；设了指向别处的 `XDG_DATA_HOME`、`XDG_CONFIG_HOME`、`XDG_STATE_HOME` 时脚本拒绝）：',
    '',
    '- 程序：`~/.local/share/clo-qq/releases/clo-server-<版本>/`，`~/.local/share/clo-qq/current` 指向正在用的那一版；',
    '- 配置（`.env`、`config.json`）：`~/.config/clo-qq/`；',
    '- 状态（账本、日志）：`~/.local/state/clo-qq/`；',
    '- 命令：`~/.local/bin/clo`（那里已经有别的东西时脚本不安装，先挪开它；`~/.local/bin` 不在 `PATH` 里时用 `~/.local/share/clo-qq/current/bin/clo`）。',
    '',
    '已经用这种布局装过的，不再运行安装脚本，升级和回滚用：',
    '',
    '```bash',
    'clo upgrade',
    '```',
    '',
    '```bash',
    'clo upgrade --rollback',
    '```',
    '',
    '升级不是自动的，只在你运行这条命令时做；`clo upgrade --check` 只看有没有新版本。',
    '',
    '**从旧布局来的**（`v1.0.0-rc1`、`v1.0.0-rc2` 那样解在 `clo-server-<版本>/` 里的）：旧目录里的 `bin/clo upgrade` 到不了这一版（它会在预检那一步失败，什么都不停）。办法是搬：先用上面的安装脚本装这一版，在旧目录里运行 `bin/clo move export`，再在新装的这一份里 `clo move import <包目录>`，自己把 `.env` 抄过去，最后 `clo install --move`。搬过来之后告知、D3 和身份确认要重新做。这条路在真实服务器上走过一次（2026-12-17，一次样本，从 `v1.0.0-rc2` 的目录搬到 `v1.0.0-rc3`）：迁移包是从旧目录导出的这一点是部署者事后回忆的，导出和导入时的输出没有留下；此外是离线测试。',
    '',
    `\`.sha256\` 和压缩包来自同一个发布：核对通过只说明下载完整，不说明是谁构建的。完整步骤见压缩包里的 README.md。`,
    '',
  ].join('\n');
}

// Returns { name, version, prerelease, dir, tarball, sha256, installer, notes, files }. Throws ReleaseError on every refusal, before anything is written.
export function buildRelease({ repo = REPO_ROOT, out = null, version = null, assets = null, env = process.env } = {}) {
  if (version !== null && !VERSION_RE.test(String(version))) throw new ReleaseError(VERSION_HELP);
  if (assets !== null && !GITHUB_REPO_RE.test(String(assets))) throw new ReleaseError('--assets 要写成 owner/name。');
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
  if (version !== null && dirty) throw new ReleaseError('工作区有未提交的改动。带 --version 的发布只能从干净的提交打包。');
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
    { ...SHIPPED_INSTALLER },
  ];
  const untracked = sources.filter((s) => !tracked.has(s.from)).map((s) => s.from);
  if (untracked.length) throw new ReleaseError(`这些文件没有被 git 跟踪，不打包：${untracked.join('、')}。`);
  const linked = sources.filter((s) => !['100644', '100755'].includes(modes.get(s.from))).map((s) => s.from);
  if (linked.length) throw new ReleaseError(`这些文件在 git 里不是普通文件（符号链接或子模块），不打包：${linked.join('、')}。`);
  const installer = assets === null ? null : Buffer.from(stampInstaller(readPlainFile(repo, INSTALLER_SOURCE).toString('utf8'), assets, version), 'utf8');
  const files = sources.filter((s) => s.to !== null).map((s) => {
    let bytes = readPlainFile(repo, s.from);
    if (s.from === CONFIG_TEMPLATE) bytes = Buffer.from(serverConfigTemplate(bytes.toString('utf8')), 'utf8');
    return { path: s.to, bytes, mode: s.to === LAUNCHER.to ? 0o755 : 0o644 };
  });
  checkPackageLock(JSON.parse(readFileSync(join(repo, 'package-lock.json'), 'utf8')), JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')), JSON.parse(readFileSync(join(repo, 'versions.lock.json'), 'utf8').replace(/^﻿/, '')));
  files.push({ path: SERVER_MARKER, bytes: Buffer.from(`${JSON.stringify({ layout: 'server', ...(version === null ? {} : { version }), ...(assets === null ? {} : { repo: assets }), commit, dirty, engines: NODE_ENGINES }, null, 2)}\n`), mode: 0o644 });
  const banned = files.filter((f) => NEVER_SHIPPED.some((re) => re.test(f.path))).map((f) => f.path);
  if (banned.length) throw new ReleaseError(`清单里有不该发布的文件：${banned.join('、')}。`);
  const paths = files.map((f) => f.path);
  if (new Set(paths).size !== paths.length) throw new ReleaseError('清单里有重复的文件。');
  files.push({ path: MANIFEST_FILE, bytes: Buffer.from(manifestText(files)), mode: 0o644 });

  const name = version === null ? `clo-server-${commit.slice(0, 7)}${dirty ? '-dirty' : ''}` : `clo-server-${version}`;
  const outDir = resolve(out ?? join(repo, 'dist'));
  const dir = join(outDir, name);
  const tarName = assets === null ? `${name}.tar.gz` : ASSET_TARBALL;
  const tarball = join(outDir, tarName);
  const installerPath = assets === null ? null : join(outDir, ASSET_INSTALLER);
  const notesPath = assets === null || version === null ? null : join(outDir, ASSET_NOTES);
  const written = [tarball, `${tarball}.sha256`, installerPath, notesPath].filter(Boolean);
  for (const p of [dir, ...written]) {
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
    // The line names the tarball as it is called on disk, so sha256sum -c works next to it.
    writeFileSync(`${tarball}.sha256`, `${sum}  ${tarName}\n`, { mode: 0o644 });
    if (installerPath) writeFileSync(installerPath, installer, { mode: 0o644 });
    if (notesPath) writeFileSync(notesPath, releaseNotes({ version, commit, sha256: sum, githubRepo: assets }), { mode: 0o644 });
    return { name, version, prerelease: version !== null && isPrerelease(version), dir, tarball, sha256: sum, commit, dirty, installer: installerPath, notes: notesPath, files: files.map((f) => f.path).sort(), externals: closure.externals };
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    for (const p of written) rmSync(p, { force: true });
    throw e;
  }
}

export function main(argv = process.argv.slice(2), { out = (s) => process.stdout.write(`${s}\n`), err = (s) => process.stderr.write(`${s}\n`), env = process.env } = {}) {
  try {
    const args = parseArgv(argv);
    const r = buildRelease({ repo: args.repo ?? REPO_ROOT, out: args.out, version: args.version, assets: args.assets, env });
    out(`服务器版已打包：${r.dir}`);
    out(`压缩包：${r.tarball}`);
    out(`sha256：${r.sha256}`);
    if (r.installer) out(`安装脚本：${r.installer}`);
    if (r.notes) out(`发布说明：${r.notes}`);
    out(`${r.files.length} 个文件${r.dirty ? '；工作区有未提交的改动，已在 clo-server.json 里标为 dirty' : ''}。`);
    out('这只是离线打包：这一份包没有在任何服务器上装过或运行过。');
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

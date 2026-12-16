// An xdg install (docs/server-layout.md section 2) under a temp HOME, built from the working tree, for tests of
// server layout 2. Linux only. Nothing here is a real install: no installer ran, no npm ran, nothing is downloaded.
//
//   const x = makeXdgInstall('label');            // one release, current -> it, empty configuration and state
//   x.writeConfig(cfg); x.writeEnv();             // what the owner would do by hand (fake values)
//   const r = x.clo(['apply']);                   // the release's own bin/clo, through ~/.local/bin/clo
//   x.clo(['status'], { via: 'current' });        // through <base>/current/bin/clo
//   x.clo(['status'], { via: 'release', version: 'v9.9.2' });   // a release's own bin/clo, typed by hand
//   x.addRelease('v9.9.2'); x.point('v9.9.2');    // a second release; flip current (and previous) to it
//   x.cleanup();                                  // in after()
//
// What it builds:
//   <tmp>/home/.local/share/clo-qq/{clo-base.json, current -> releases/clo-server-<v>, releases/clo-server-<v>/}
//   <tmp>/home/.config/clo-qq/  (0700, empty)      <tmp>/home/.local/state/clo-qq/  (0700, empty)
//   <tmp>/home/.local/bin/clo -> ../share/clo-qq/current/bin/clo
//   <tmp>/stubs/{systemctl,loginctl}   (log to <tmp>/systemctl.log and loginctl.log; is-active reads <tmp>/unit-state.txt)
//   <tmp>/xdg-runtime/bus              (what assertServiceHost looks for)
// A release directory holds what src/tools/release-server.mjs ships (the import closure of the console and the bot,
// persona/, policy/, the fixed files, bin/clo, bin/clo-server-install.sh, clo-server.json, MANIFEST.sha256), copied
// from the working tree without git, plus node_modules as a link to the repository's, where npm ci would put the SDK.
//
// The console runs in its REAL mode: bin/clo drops every CLO_TEST_* name, and CLO_TEST_ROOT would select the plain
// layout anyway. So there is no loopback guard and no test hook: only run commands that make no request (apply,
// doctor, status, install with the stub systemctl, mode, the refusals), give no loopback override in the config, and
// use fake Keys. Where the tests run as root, every command runs as nobody (clo install refuses root) and the whole
// tree is given to nobody; the test process itself (root) can still read and write it, and must call x.own() after
// writing files of its own into it.
// For path logic alone, resolvePaths(env, { repoRoot }) with a bare tree (x.release(), or a few directories and a
// marker) is enough and much cheaper than a command.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { MODULES_LISTING, nodeModulesListing } from '../../src/cli/doctor.mjs';
import { NODE_ENGINES, SERVER_MARKER } from '../../src/cli/layout.mjs';
import { BASE_MARKER, BASE_MARKER_TEXT, CURRENT_LINK, PREVIOUS_LINK, RELEASES_DIR } from '../../src/clo-plugin/lib/core/config.js';
import { importClosure, manifestText, serverConfigTemplate, SHIPPED_INSTALLER } from '../../src/tools/release-server.mjs';
import { APP_ID, FAKE_KEY, FAKE_SECRET, NODE, ROOT } from './_cli-helper.mjs';

export const XDG_LINUX_ONLY = process.platform === 'linux' ? false : 'Linux only: the xdg layout is the server layout';
const BASH = ['/bin/bash', '/usr/bin/bash'].find((p) => existsSync(p));
const SYS_PATH = '/usr/local/bin:/usr/bin:/bin';
// clo install refuses root. Where the tests run as root, the install side runs as nobody.
export const AS = typeof process.getuid === 'function' && process.getuid() === 0 ? { uid: 65534, gid: 65534 } : {};
// The lists of src/tools/release-server.mjs (FIXED_FILES, WHOLE_DIRS), which it does not export.
const FIXED_FILES = ['.env.example', 'package.json', 'package-lock.json', 'versions.lock.json', 'LICENSE', 'README.md'];
const WHOLE_DIRS = ['persona', 'policy'];
const MANIFEST_FILE = 'MANIFEST.sha256';

const SYSTEMCTL = (base) => `#!${BASH}
printf '%s\\n' "$*" >> '${base}/systemctl.log'
s=inactive
[ -f '${base}/unit-state.txt' ] && read -r s < '${base}/unit-state.txt'
case "$2" in
  is-active) echo "$s"; [ "$s" = active ] && exit 0; exit 3 ;;
esac
exit 0
`;
const LOGINCTL = (base) => `#!${BASH}\nprintf '%s\\n' "$*" >> '${base}/loginctl.log'\necho yes\n`;

function walk(dir, rel = '') {
  const out = [];
  for (const e of readdirSync(join(dir, rel), { withFileTypes: true })) {
    if (e.name.startsWith('.')) continue;
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...walk(dir, r));
    else if (e.isFile()) out.push(r);
  }
  return out;
}

// The import closure is the same for every release of one test file: parsed once.
let closure = null;

// The files of a release, from the working tree: { path, bytes, mode }, the marker and the manifest included.
// repo: the repository the marker names (a tarball built by the release workflow has one). replace: { path: bytes }
// for files a test ships with other content (a stand-in installer, a lock file without the project's own locks); the
// manifest lists what is shipped, so such a release still matches its manifest.
export function releaseFiles(version, { repo = null, replace = {} } = {}) {
  closure ??= importClosure(ROOT).files;
  const sources = [
    ...closure.map((f) => ({ from: f, to: f })),
    ...WHOLE_DIRS.flatMap((d) => walk(join(ROOT, d)).map((f) => ({ from: `${d}/${f}`, to: `${d}/${f}` }))),
    ...FIXED_FILES.map((f) => ({ from: f, to: f })),
    { from: 'config.example.json', to: 'config.example.json' },
    { from: 'server/bin/clo', to: 'bin/clo' },
    { ...SHIPPED_INSTALLER },
  ];
  const files = sources.map((s) => {
    let bytes = readFileSync(join(ROOT, ...s.from.split('/')));
    if (s.from === 'config.example.json') bytes = Buffer.from(serverConfigTemplate(bytes.toString('utf8')), 'utf8');
    if (Object.hasOwn(replace, s.to)) bytes = Buffer.from(replace[s.to]);
    return { path: s.to, bytes, mode: s.to === 'bin/clo' ? 0o755 : 0o644 };
  });
  files.push({ path: SERVER_MARKER, bytes: Buffer.from(`${JSON.stringify({ layout: 'server', version, ...(repo ? { repo } : {}), commit: '0'.repeat(40), dirty: false, engines: NODE_ENGINES }, null, 2)}\n`), mode: 0o644 });
  files.push({ path: MANIFEST_FILE, bytes: Buffer.from(manifestText(files)), mode: 0o644 });
  return files;
}

// A release directory at dir: the files above, a copy of the repository's node_modules, and its listing as the
// installer writes it after npm ci.
export function writeRelease(dir, version, opts) {
  for (const f of releaseFiles(version, opts)) {
    const abs = join(dir, ...f.path.split('/'));
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, f.bytes);
    chmodSync(abs, f.mode);
  }
  cpSync(join(ROOT, 'node_modules'), join(dir, 'node_modules'), { recursive: true, verbatimSymlinks: true });
  writeFileSync(join(dir, MODULES_LISTING), nodeModulesListing(dir));
  return dir;
}

export const sha256Of = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

export function makeXdgInstall(label, { version = 'v9.9.1', current = true, binLink = true } = {}) {
  // realpath: the program finds its base from its own real location, and compares it with HOME's.
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), `clo-xdg-${label}-`)));
  chmodSync(tmp, 0o755);
  const home = join(tmp, 'home');
  const base = join(home, '.local', 'share', 'clo-qq');
  const configDir = join(home, '.config', 'clo-qq');
  const stateDir = join(home, '.local', 'state', 'clo-qq');
  const runtime = join(stateDir, 'runtime');
  const stubs = join(tmp, 'stubs');
  const xdgRuntime = join(tmp, 'xdg-runtime');
  const releases = join(base, RELEASES_DIR);
  mkdirSync(releases, { recursive: true });
  for (const d of [configDir, stateDir]) {
    mkdirSync(d, { recursive: true, mode: 0o700 });
    chmodSync(d, 0o700);
  }
  for (const d of [stubs, xdgRuntime, join(home, '.local', 'bin'), join(tmp, 'tmp')]) mkdirSync(d, { recursive: true });
  writeFileSync(join(xdgRuntime, 'bus'), '');
  for (const [name, text] of [['systemctl', SYSTEMCTL(tmp)], ['loginctl', LOGINCTL(tmp)]]) {
    writeFileSync(join(stubs, name), text);
    chmodSync(join(stubs, name), 0o755);
  }
  writeFileSync(join(base, BASE_MARKER), BASE_MARKER_TEXT);

  const x = { tmp, home, base, releases, configDir, stateDir, runtime, stubs, xdgRuntime, version };
  x.release = (v = x.version) => join(releases, `clo-server-${v}`);
  x.own = () => {
    if (AS.uid) spawnSync('chown', ['-R', '-h', `${AS.uid}:${AS.gid}`, tmp], { env: { PATH: SYS_PATH } });
  };
  x.addRelease = (v) => {
    const dir = writeRelease(x.release(v), v);
    x.own();
    return dir;
  };
  // A link is replaced the way the design says: a temporary link renamed over the old one.
  const link = (name, target) => {
    const tmpLink = join(base, `.${name}.tmp`);
    rmSync(tmpLink, { force: true });
    symlinkSync(target, tmpLink);
    renameSync(tmpLink, join(base, name));
  };
  x.point = (v, { previous = true } = {}) => {
    const was = x.currentVersion();
    if (previous && was && was !== v) link(PREVIOUS_LINK, join(RELEASES_DIR, `clo-server-${was}`));
    link(CURRENT_LINK, join(RELEASES_DIR, `clo-server-${v}`));
    x.version = v;
    x.own();
  };
  x.currentVersion = () => {
    try {
      return /clo-server-(.+)$/.exec(realpathSync(join(base, CURRENT_LINK)))?.[1] ?? null;
    } catch {
      return null;
    }
  };
  x.env = { PATH: `${stubs}:${SYS_PATH}`, HOME: home, XDG_RUNTIME_DIR: xdgRuntime, CLO_NODE: NODE, LANG: 'C.UTF-8', TMPDIR: join(tmp, 'tmp'), USER: 'nobody', LOGNAME: 'nobody' };
  // via: 'link' (~/.local/bin/clo), 'current' (<base>/current/bin/clo) or 'release' (releases/clo-server-<version>/bin/clo).
  x.launcher = ({ via = 'link', version: v = x.version } = {}) => ({
    link: join(home, '.local', 'bin', 'clo'), current: join(base, CURRENT_LINK, 'bin', 'clo'), release: join(x.release(v), 'bin', 'clo'),
  }[via]);
  x.clo = (argv, { via = 'link', version: v, env = {}, cwd = home } = {}) => {
    const r = spawnSync(BASH, [x.launcher({ via, version: v }), ...argv], { cwd, env: { ...x.env, ...env }, encoding: 'utf8', timeout: 120000, ...AS });
    return { code: r.status, out: r.stdout ?? '', err: r.stderr ?? '', text: `${r.stdout ?? ''}\n${r.stderr ?? ''}` };
  };
  x.writeConfig = (cfg) => {
    writeFileSync(join(configDir, 'config.json'), `${JSON.stringify(cfg, null, 2)}\n`, { mode: 0o600 });
    x.own();
  };
  // The template the release ships, as the owner would copy it: dry-run, empty lists, no loopback override.
  x.templateConfig = () => JSON.parse(readFileSync(join(x.release(), 'config.example.json'), 'utf8'));
  x.writeEnv = (text = `CLO_QQ_APP_ID=${APP_ID}\nCLO_QQ_APP_SECRET=${FAKE_SECRET}\nCLO_CHAT_API_KEY=${FAKE_KEY}\n`) => {
    writeFileSync(join(configDir, '.env'), text, { mode: 0o600 });
    chmodSync(join(configDir, '.env'), 0o600);
    x.own();
  };
  x.log = (name) => (existsSync(join(tmp, `${name}.log`)) ? readFileSync(join(tmp, `${name}.log`), 'utf8').trim().split('\n').filter(Boolean) : []);
  x.unitState = (state) => {
    writeFileSync(join(tmp, 'unit-state.txt'), `${state}\n`);
    x.own();
  };
  x.unitFile = join(home, '.config', 'systemd', 'user', 'clo-qq.service');
  x.cleanup = () => rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });

  x.addRelease(version);
  if (current) x.point(version);
  if (binLink) symlinkSync(join('..', 'share', 'clo-qq', CURRENT_LINK, 'bin', 'clo'), join(home, '.local', 'bin', 'clo'));
  x.own();
  return x;
}

// A bare tree for resolvePaths(env, { repoRoot }): directories and, when asked, the marker. No program files.
export function bareTree(label, { marker = BASE_MARKER_TEXT, parent = ['.local', 'share', 'clo-qq'], name = 'clo-server-v9.9.1', releasesName = RELEASES_DIR } = {}) {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), `clo-xdg-bare-${label}-`)));
  const home = join(tmp, 'home');
  const base = join(home, ...parent);
  const repoRoot = join(base, releasesName, name);
  mkdirSync(repoRoot, { recursive: true });
  if (marker !== null) writeFileSync(join(base, BASE_MARKER), marker);
  return { tmp, home, base, repoRoot, cleanup: () => rmSync(tmp, { recursive: true, force: true }) };
}

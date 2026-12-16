// A release whose files differ from its two lists (MANIFEST.sha256 from the release tool, NODE_MODULES.sha256 from the
// installer after npm ci) does not start, cannot go live and is not switched to; doctor, status and the way out stay
// usable. The owner's decision of 2026-12-16. Offline: temp trees and the xdg test install, no bot, no request.
// No .env is ever written here, so a start that got past the check under test would still stop before any connection.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { MANIFEST_FILE, MODULES_LISTING, nodeModulesListing, verifyRelease } from '../../src/cli/doctor.mjs';
import { RUN_EXIT } from '../../src/cli/run.mjs';
import { makeXdgInstall, XDG_LINUX_ONLY } from './_xdg-helper.mjs';

const LINUX_ONLY = XDG_LINUX_ONLY;
const made = [];
after(() => {
  for (const c of made) c();
});

const sha = (s) => createHash('sha256').update(s).digest('hex');

// A small tree shaped like a release: two listed files, node_modules with a file and a link, both lists.
function tree() {
  const dir = mkdtempSync(join(tmpdir(), 'clo-verify-'));
  made.push(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'src'));
  mkdirSync(join(dir, 'node_modules', 'pkg', 'lib'), { recursive: true });
  writeFileSync(join(dir, 'a.txt'), 'a\n');
  writeFileSync(join(dir, 'src', 'b.js'), 'b\n');
  writeFileSync(join(dir, MANIFEST_FILE), `${sha('a\n')}  a.txt\n${sha('b\n')}  src/b.js\n`);
  writeFileSync(join(dir, 'node_modules', 'pkg', 'lib', 'index.js'), 'one\n');
  symlinkSync('lib/index.js', join(dir, 'node_modules', 'pkg', 'main'));
  writeFileSync(join(dir, MODULES_LISTING), nodeModulesListing(dir));
  return dir;
}
const OK = { manifest: true, extra: true, modules: true };

test('verifyRelease: an untouched tree passes; each kind of damage is named by its path, alone', { skip: LINUX_ONLY }, () => {
  const fresh = tree();
  assert.deepEqual(verifyRelease(fresh, { exact: true }), OK, 'positive control');
  // The text is the installer's: files by hash, links by target, whole lines in byte order (digits before "link:").
  assert.equal(readFileSync(join(fresh, MODULES_LISTING), 'utf8'), `${sha('one\n')}  node_modules/pkg/lib/index.js\nlink:lib/index.js  node_modules/pkg/main\n`);

  const cases = [
    ['a program file changed', (d) => writeFileSync(join(d, 'src', 'b.js'), 'B\n'), 'manifest', /与发布清单不符：src\/b\.js$/],
    ['a program file missing', (d) => unlinkSync(join(d, 'a.txt')), 'manifest', /与发布清单不符：a\.txt$/],
    ['an extra program file', (d) => writeFileSync(join(d, 'src', 'c.js'), 'c\n'), 'extra', /清单没有列的文件：src\/c\.js$/],
    ['an extra file at the top', (d) => writeFileSync(join(d, '.env'), 'X=1\n'), 'extra', /清单没有列的文件：\.env$/],
    ['a listed file replaced by a link', (d) => { unlinkSync(join(d, 'a.txt')); writeFileSync(join(d, 'elsewhere'), 'a\n'); symlinkSync('elsewhere', join(d, 'a.txt')); }, 'extra', /清单没有列的文件：a\.txt、elsewhere$/],
    ['a module file changed', (d) => writeFileSync(join(d, 'node_modules', 'pkg', 'lib', 'index.js'), 'two\n'), 'modules', /与安装时的清单不符：node_modules\/pkg\/lib\/index\.js$/],
    ['a module file missing', (d) => unlinkSync(join(d, 'node_modules', 'pkg', 'lib', 'index.js')), 'modules', /清单不符：node_modules\/pkg\/lib\/index\.js$/],
    ['an extra module file', (d) => writeFileSync(join(d, 'node_modules', 'pkg', 'evil.js'), 'x\n'), 'modules', /清单不符：node_modules\/pkg\/evil\.js$/],
    ['a module link with another target', (d) => { unlinkSync(join(d, 'node_modules', 'pkg', 'main')); symlinkSync('lib/other.js', join(d, 'node_modules', 'pkg', 'main')); }, 'modules', /清单不符：node_modules\/pkg\/main$/],
    ['a module file replaced by a link to the same bytes', (d) => { const f = join(d, 'node_modules', 'pkg', 'lib', 'index.js'); renameSync(f, join(d, 'node_modules', 'pkg', 'lib', 'real.js')); symlinkSync('real.js', f); }, 'modules', /清单不符：node_modules\/pkg\/lib\/index\.js、node_modules\/pkg\/lib\/real\.js$/],
    ['node_modules is a link', (d) => { renameSync(join(d, 'node_modules'), join(d, '..', `nm-${process.pid}-${made.length}`)); made.push(() => rmSync(join(d, '..', `nm-${process.pid}-${made.length}`), { recursive: true, force: true })); symlinkSync('/nonexistent', join(d, 'node_modules')); }, 'modules', /^node_modules 不是目录$/],
    ['node_modules is gone', (d) => rmSync(join(d, 'node_modules'), { recursive: true }), 'modules', /^node_modules 不在/],
    ['the list is gone', (d) => unlinkSync(join(d, MODULES_LISTING)), 'modules', /^absent$/],
    ['the list is not a list', (d) => writeFileSync(join(d, MODULES_LISTING), 'hello\n'), 'modules', /读不懂$/],
    ['the list is empty', (d) => writeFileSync(join(d, MODULES_LISTING), ''), 'modules', /读不懂$/],
    ['the list names a file outside node_modules', (d) => writeFileSync(join(d, MODULES_LISTING), `${sha('a\n')}  a.txt\n`), 'modules', /读不懂$/],
  ];
  for (const [label, damage, field, re] of cases) {
    const d = tree();
    damage(d);
    const found = verifyRelease(d, { exact: true });
    assert.match(String(found[field]), re, `${label}: ${JSON.stringify(found)}`);
    for (const other of Object.keys(OK).filter((k) => k !== field)) assert.equal(found[other], true, `${label}: only ${field} is wrong, ${JSON.stringify(found)}`);
  }
  // Without exact (a plain release directory also holds the owner's files) an extra file is not looked for; a file
  // the manifest lists is skipped when asked (versions.lock.json there).
  const plain = tree();
  writeFileSync(join(plain, '.env'), 'X=1\n');
  writeFileSync(join(plain, 'a.txt'), 'changed\n');
  assert.equal(verifyRelease(plain, { exact: false }).extra, true);
  assert.match(verifyRelease(plain, { exact: false }).manifest, /a\.txt/);
  const leftOut = Object.fromEntries([['exact', false], ['s' + 'kip', new Set(['a.txt'])]]);
  assert.equal(verifyRelease(plain, leftOut).manifest, true);
});

const DAMAGES = [
  ['a program file changed', (rel) => writeFileSync(join(rel, 'persona', 'SOUL.md'), 'edited\n'), 'release_manifest', /与发布清单不符：persona\/SOUL\.md/],
  ['an extra program file', (rel) => writeFileSync(join(rel, 'src', 'cli', 'extra.mjs'), '// extra\n'), 'release_manifest', /清单没有列的文件：src\/cli\/extra\.mjs/],
  ['a module file changed', (rel) => writeFileSync(join(rel, 'node_modules', 'ws', 'package.json'), '{}\n'), 'release_modules', /node_modules 与安装时的清单不符：node_modules\/ws\/package\.json/],
  ['the list of node_modules is gone', (rel) => unlinkSync(join(rel, MODULES_LISTING)), 'release_modules', /没有 NODE_MODULES\.sha256/],
];

test('an installed release that differs from its lists: doctor fails, start and run are refused, live is refused; status, stop and upgrade --status still work', { skip: LINUX_ONLY }, () => {
  for (const [label, damage, id, re] of DAMAGES) {
    const x = makeXdgInstall('integrity');
    made.push(x.cleanup);
    x.writeConfig(x.templateConfig());
    assert.equal(x.clo(['apply']).code, 0, label);
    const check = (r, name) => JSON.parse(r.out).checks.find((c) => c.id === name);

    // Positive control, same install before the damage: both checks pass, and start gets past the integrity check to
    // the next refusal (no .env here, so nothing is ever started).
    const before = x.clo(['doctor', '--json']);
    assert.equal(check(before, 'release_manifest').ok, true, check(before, 'release_manifest').detail);
    assert.equal(check(before, 'release_modules').ok, true, check(before, 'release_modules').detail);
    const startBefore = x.clo(['start']);
    assert.notEqual(startBefore.code, 0, label);
    assert.doesNotMatch(startBefore.text, /完整性核对/, label);

    damage(x.release());
    x.own();
    const doctor = x.clo(['doctor', '--json']);
    const report = JSON.parse(doctor.out);
    assert.equal(report.ok, false, label);
    assert.deepEqual(report.failed.filter((f) => f.startsWith('release_')), [id], label);
    assert.equal(check(doctor, id).severity, 'error', label);
    assert.match(check(doctor, id).detail, re, label);
    assert.match(check(doctor, id).detail, /修复：clo upgrade --version <版本> 换到一个完整的版本，或 clo upgrade --rollback；不要手改这个目录/, label);

    const start = x.clo(['start']);
    assert.equal(start.code, 1, `${label}: ${start.text}`);
    assert.match(start.err, /在用的发布目录没有通过完整性核对（.+），不启动。详情：clo doctor。/, label);
    assert.match(start.err, re, label);
    const run = x.clo(['run']);
    assert.equal(run.code, RUN_EXIT.refusedStart, `${label}: ${run.text}`);
    assert.match(run.text, /完整性核对/, label);
    assert.equal(existsSync(join(x.runtime, 'pids', 'gateway.json')), false, 'nothing was started');
    const live = x.clo(['mode', 'live']);
    assert.notEqual(live.code, 0, label);
    assert.match(live.text, /doctor/, label);

    // Looking and getting out are never gated.
    for (const argv of [['status'], ['stop'], ['upgrade', '--status'], ['apply']]) {
      const r = x.clo(argv);
      assert.doesNotMatch(r.text, /完整性核对/, `${label}: ${argv.join(' ')}`);
      assert.equal(r.code, 0, `${label}: ${argv.join(' ')}: ${r.text}`);
    }
  }
});

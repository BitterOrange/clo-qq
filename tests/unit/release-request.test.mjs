// The release request (user's decision, 2026-12-23): which commits ask CI for a release, and which never do. The
// decision is a pure function over what git says of the head commit; the reading is run against temporary
// repositories. Offline: nothing here asks GitHub anything. Every refusal has a request that passes beside it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { decide, gather, kindOf, main, NO_REQUEST, parseRequest, REQUEST_FILE, RequestError, VERSION_RE } from '../../src/tools/release-request.mjs';
import { isPrerelease, NEVER_SHIPPED, VERSION_RE as TOOL_VERSION_RE } from '../../src/tools/release-server.mjs';
import { cleanChildEnv } from '../harness/clean-env.mjs';
import { ROOT } from './_cli-helper.mjs';

// git is found on the caller's PATH; nothing else of the shell reaches it. The Windows shards run each test file with
// a PATH that has no git on it, and the tool itself only ever runs on the Linux runner, so the tests that build
// repositories are Linux only, as the release tool's are.
const LINUX_ONLY = process.platform === 'linux' ? false : 'Linux only: builds git repositories, and the tool runs on the Linux runner';
const GIT_ENV = cleanChildEnv({ PATH: process.env.PATH });

const P = 'a'.repeat(40);
const text = (version, kind = kindOf(version), parent = P) => `version: ${version}\nkind: ${kind}\nparent: ${parent}\n`;
const ask = (over = {}) => decide({ parents: [P], changed: [REQUEST_FILE], text: text('v1.0.1-rc6'), ...over });
const refused = (over, why) => assert.throws(() => ask(over), (e) => e instanceof RequestError && why.test(e.message), JSON.stringify(over));

test('the pattern is the release tool\'s, and the kind follows the version as the release tool reads it', () => {
  assert.equal(VERSION_RE.source, TOOL_VERSION_RE.source);
  for (const v of ['v1.0.0', 'v1.0.1-rc6', 'v12.3.4-rc10', 'v0.0.1']) assert.equal(kindOf(v) === 'prerelease', isPrerelease(v), v);
  // The file lives where the release tool never ships anything from, so a request cannot change the released bytes.
  assert.ok(NEVER_SHIPPED.some((re) => re.test(REQUEST_FILE)), 'under .github/');
  assert.ok(!NEVER_SHIPPED.some((re) => re.test('README.md')), 'positive control: a shipped file');
  assert.ok(readFileSync(join(ROOT, '.gitattributes'), 'utf8').includes('.github/release-request text eol=lf'));
});

test('the file as checked in asks for nothing, or is a well-formed request', () => {
  const bytes = readFileSync(join(ROOT, REQUEST_FILE));
  assert.ok(!bytes.includes(13), 'LF only');
  const parsed = parseRequest(bytes.toString('utf8'));
  if (parsed !== null) assert.ok(VERSION_RE.test(parsed.version) && parsed.kind === kindOf(parsed.version) && /^[0-9a-f]{40}$/.test(parsed.parent));
});

test('parseRequest: "version: none" or the three lines in order, after # lines; nothing else', () => {
  assert.equal(parseRequest(`${NO_REQUEST}\n`), null);
  assert.equal(parseRequest(`# a note\n# another\n${NO_REQUEST}`), null, 'a missing final newline is fine');
  assert.deepEqual(parseRequest(`# why\n${text('v1.0.1')}`), { version: 'v1.0.1', kind: 'final', parent: P });
  for (const bad of ['', '# only a note\n', `${NO_REQUEST}\n\n`, `\n${NO_REQUEST}\n`, `${NO_REQUEST} \n`, 'version: None\n', `${NO_REQUEST}\r\n`, text('v1.0.1').replace(/\n/g, '\r\n'),
    `${text('v1.0.1')}# after\n`, `kind: final\nversion: v1.0.1\nparent: ${P}\n`, `version: v1.0.1\nkind: final\n`, `version: v1.0.1\nkind: final\nparent: ${P}\nextra: 1\n`,
    `version:v1.0.1\nkind: final\nparent: ${P}\n`, `version: v1.0.1\n# between\nkind: final\nparent: ${P}\n`, `version: v1.0.1\nkind: final\nparent: ${P}\tx\n`, 'version: 版本\nkind: final\nparent: x\n', null, 7]) {
    assert.throws(() => parseRequest(bad), RequestError, JSON.stringify(bad));
  }
});

test('decide: a commit that does not change the file, or leaves it at none, asks for nothing, whatever else it does', () => {
  assert.equal(ask(), 'v1.0.1-rc6', 'positive control: a request');
  assert.equal(ask({ changed: ['README.md', 'src/cli/clo.mjs'] }), null, 'an ordinary commit, even with an old request still in the file');
  assert.equal(ask({ changed: [] }), null);
  assert.equal(ask({ changed: null, parents: [] }), null, 'a commit with no parent');
  assert.equal(ask({ text: `${NO_REQUEST}\n`, changed: [REQUEST_FILE, 'README.md'] }), null, 'withdrawn, together with other changes');
  assert.equal(ask({ text: `${NO_REQUEST}\n`, parents: [P, 'b'.repeat(40)] }), null, 'a merge that brings none');
  assert.equal(ask({ text: null }), null, 'the file was removed');
});

test('decide: a request with a defect is refused, each next to the request that passes', () => {
  assert.equal(ask({ text: text('v1.0.1') }), 'v1.0.1', 'positive control: a final');
  // Not alone in its commit, or in a merge.
  refused({ changed: [REQUEST_FILE, 'src/cli/clo.mjs'] }, /nothing else/);
  refused({ changed: ['.github/workflows/release.yml', REQUEST_FILE] }, /nothing else/);
  refused({ parents: [P, 'b'.repeat(40)] }, /one parent/);
  // The kind line: a dropped -rcN must not publish a final, nor a final go out as a pre-release.
  refused({ text: text('v1.0.1', 'prerelease') }, /kind must be "final"/);
  refused({ text: text('v1.0.1-rc6', 'final') }, /kind must be "prerelease"/);
  refused({ text: text('v1.0.1-rc6', 'Prerelease') }, /kind must be/);
  // The version.
  for (const v of ['v1.0.1-rc0', 'v01.0.1', '1.0.1', 'v1.0', 'v1.0.1-rc.6', 'v1.0.1-beta', 'none', 'v1.0.1 --prerelease', 'v1.0.1;id']) refused({ text: text(v, 'final') }, /not like v1\.0\.0/);
  // The parent line: a request carried to another commit (cherry-pick, revert, rebase) names the wrong one.
  refused({ parents: ['c'.repeat(40)] }, /another commit/);
  refused({ text: text('v1.0.1-rc6', 'prerelease', P.slice(0, 12)) }, /another commit/);
  refused({ text: text('v1.0.1-rc6', 'prerelease', P.toUpperCase()) }, /another commit/);
  // Garbage in the file is a refusal, not silence.
  refused({ text: 'release please\n' }, /must hold/);
});

// The reading, on real repositories. Line-end conversion is off in them, as it is not on a Windows runner by default.
const repos = [];
after(() => repos.forEach((d) => rmSync(d, { recursive: true, force: true })));
function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'clo-request-'));
  repos.push(dir);
  const git = (...args) => {
    const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8', env: { ...GIT_ENV, GIT_CONFIG_GLOBAL: join(dir, 'no-global'), GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' } });
    assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  git('init', '-q', '-b', 'work');
  git('config', 'core.autocrlf', 'false');
  mkdirSync(join(dir, '.github'));
  const put = (file, body) => writeFileSync(join(dir, file), body);
  const commit = (message) => {
    git('add', '-A');
    git('commit', '-q', '--allow-empty', '-m', message);
    return git('rev-parse', 'HEAD');
  };
  put(REQUEST_FILE, `${NO_REQUEST}\n`);
  put('code.txt', 'one\n');
  const first = commit('start');
  return { dir, git, put, commit, first };
}
const run = (dir) => {
  const out = [];
  const err = [];
  const code = main({ repo: dir, env: GIT_ENV, out: (s) => out.push(s), err: (s) => err.push(s) });
  return { code, out: out.join('\n'), err: err.join('\n') };
};

test('on a repository: an ordinary commit is quiet, a request prints its version, a defect fails', { skip: LINUX_ONLY }, () => {
  const r = repo();
  assert.deepEqual(run(r.dir), { code: 0, out: '', err: 'No release request on this commit.' }, 'the first commit has no parent');
  r.put('code.txt', 'two\n');
  const code = r.commit('work');
  assert.deepEqual(gather(r.dir, GIT_ENV), { parents: [r.first], changed: ['code.txt'], text: `${NO_REQUEST}\n` });
  assert.equal(run(r.dir).out, '');
  // The request, alone in its commit.
  r.put(REQUEST_FILE, text('v1.0.1-rc6', 'prerelease', code));
  const asked = r.commit('request');
  assert.deepEqual(run(r.dir), { code: 0, out: 'v1.0.1-rc6', err: 'Release request on this commit: v1.0.1-rc6 (prerelease).' });
  // The next ordinary commit: the old request is still in the file and asks for nothing.
  r.put('code.txt', 'three\n');
  r.commit('more work');
  assert.deepEqual(run(r.dir), { code: 0, out: '', err: 'No release request on this commit.' });
  // The same text again on a later commit (as a revert of a withdrawal would bring it back): it names the wrong parent.
  r.put(REQUEST_FILE, `${NO_REQUEST}\n`);
  r.commit('withdraw');
  assert.equal(run(r.dir).out, '');
  r.put(REQUEST_FILE, text('v1.0.1-rc6', 'prerelease', code));
  r.commit('the old request again');
  const again = run(r.dir);
  assert.equal(again.code, 1);
  assert.equal(again.out, '');
  assert.match(again.err, /^::error::Release request refused: parent must be .* Nothing is built\.$/);
  assert.notEqual(asked, r.git('rev-parse', 'HEAD'));
  // A retry on top of it names its own parent and passes.
  r.put(REQUEST_FILE, text('v1.0.1-rc6', 'prerelease', r.git('rev-parse', 'HEAD')));
  r.commit('request again');
  assert.equal(run(r.dir).out, 'v1.0.1-rc6');
});

test('on a repository: a request bundled with code, a merge, a removed or renamed file, CRLF in the commit', { skip: LINUX_ONLY }, () => {
  const r = repo();
  r.put(REQUEST_FILE, text('v1.0.1', 'final', r.first));
  r.put('code.txt', 'two\n');
  r.commit('request with code');
  assert.match(run(r.dir).err, /nothing else/);
  // A merge that brings a request from a side branch.
  const m = repo();
  m.git('checkout', '-q', '-b', 'side');
  m.put(REQUEST_FILE, text('v1.0.1', 'final', m.first));
  m.commit('request on the side');
  m.git('checkout', '-q', 'work');
  m.put('code.txt', 'two\n');
  m.commit('work');
  m.git('merge', '-q', '--no-ff', '-m', 'merge', 'side');
  assert.equal(gather(m.dir, GIT_ENV).parents.length, 2, 'positive control: a merge commit');
  const merged = run(m.dir);
  assert.equal(merged.code, 1);
  assert.match(merged.err, /one parent/);
  // Removed: asks for nothing. Renamed: the old path is gone, so the same.
  const d = repo();
  d.git('rm', '-q', REQUEST_FILE);
  d.commit('remove');
  assert.deepEqual(run(d.dir), { code: 0, out: '', err: 'No release request on this commit.' });
  const n = repo();
  n.git('mv', REQUEST_FILE, '.github/release-request.old');
  n.commit('rename');
  assert.equal(run(n.dir).code, 0);
  assert.equal(run(n.dir).out, '');
  // CRLF stored in the commit is refused, where the same request with LF passes.
  const c = repo();
  c.put(REQUEST_FILE, text('v1.0.1', 'final', c.first).replace(/\n/g, '\r\n'));
  c.commit('crlf request');
  assert.match(run(c.dir).err, /plain ASCII with LF/);
  c.put(REQUEST_FILE, text('v1.0.1', 'final', c.git('rev-parse', 'HEAD')));
  c.commit('lf request');
  assert.equal(run(c.dir).out, 'v1.0.1');
});

test('a checkout too shallow to hold the parent fails; with depth 2 it reads the request', { skip: LINUX_ONLY }, () => {
  const r = repo();
  r.put(REQUEST_FILE, text('v1.0.1-rc6', 'prerelease', r.first));
  r.commit('request');
  const clone = (depth) => {
    const dir = mkdtempSync(join(tmpdir(), 'clo-request-clone-'));
    repos.push(dir);
    const c = spawnSync('git', ['clone', '-q', '--depth', String(depth), pathToFileURL(r.dir).href, dir], { encoding: 'utf8', env: GIT_ENV });
    assert.equal(c.status, 0, c.stderr);
    return dir;
  };
  // Git itself hides the parent of the last commit a shallow checkout holds; the tool reads it from the commit.
  const one = clone(1);
  assert.equal(spawnSync('git', ['rev-list', '--parents', '-n', '1', 'HEAD'], { cwd: one, encoding: 'utf8', env: GIT_ENV }).stdout.trim().split(' ').length, 1, 'positive control');
  const shallow = run(one);
  assert.equal(shallow.code, 1);
  assert.match(shallow.err, /depth of 2/);
  assert.deepEqual(run(clone(2)), { code: 0, out: 'v1.0.1-rc6', err: 'Release request on this commit: v1.0.1-rc6 (prerelease).' });
});

test('run as a program: only the version on stdout with the same line in the summary, and exit 1 for a refused request', { skip: LINUX_ONLY }, () => {
  const r = repo();
  r.put(REQUEST_FILE, text('v1.0.1-rc6', 'prerelease', r.first));
  r.commit('request');
  const summary = join(r.dir, 'summary.md');
  const p = spawnSync(process.execPath, [join(ROOT, 'src', 'tools', 'release-request.mjs')], { cwd: r.dir, encoding: 'utf8', env: { ...GIT_ENV, GITHUB_STEP_SUMMARY: summary } });
  assert.equal(p.status, 0, p.stderr);
  assert.equal(p.stdout, 'v1.0.1-rc6\n');
  assert.equal(readFileSync(summary, 'utf8'), 'Release request on this commit: v1.0.1-rc6 (prerelease).\n');
  // A refused request must fail the step that runs it: with exit 0 the build would go on as for an ordinary push.
  r.put(REQUEST_FILE, text('v1.0.1-rc6', 'prerelease', r.git('rev-parse', 'HEAD')));
  r.put('code.txt', 'two\n');
  r.commit('request with code');
  const bad = spawnSync(process.execPath, [join(ROOT, 'src', 'tools', 'release-request.mjs')], { cwd: r.dir, encoding: 'utf8', env: { ...GIT_ENV } });
  assert.equal(bad.status, 1);
  assert.equal(bad.stdout, '');
  assert.match(bad.stderr, /^::error::Release request refused: /);
});

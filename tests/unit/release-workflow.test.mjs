// Static checks on .github/workflows/release.yml and the smoke script it calls. The workflow itself has never run
// here: these read its text. They hold it to: one pinned action, a read-only token everywhere but the publish job, no
// secret, nothing from the event written into a script, the tag checked against the release tool's pattern, the tests
// and the smoke test before the release, and no way to replace an existing release.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { ASSET_INSTALLER, ASSET_NOTES, ASSET_TARBALL, VERSION_RE } from '../../src/tools/release-server.mjs';
import { ROOT } from './_cli-helper.mjs';

// The workflow files are not pinned to LF: a Windows checkout may hold them with CRLF, and the patterns below are
// written for LF.
const read = (...p) => readFileSync(join(ROOT, ...p), 'utf8').replace(/\r\n/g, '\n');
const WORKFLOW = read('.github', 'workflows', 'release.yml');
const CHECKOUT = 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1';

// The scripts of a workflow text: every `run:` value, a block (run: |) or a single line.
function runBlocks(text) {
  const lines = text.split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i += 1) {
    const m = /^(\s*)(?:- )?run:\s*(.*)$/.exec(lines[i]);
    if (!m) continue;
    if (!/^[|>][+-]?$/.test(m[2])) {
      out.push(m[2]);
      continue;
    }
    const indent = lines[i].search(/\S/);
    const body = [];
    for (let j = i + 1; j < lines.length && (lines[j].trim() === '' || lines[j].search(/\S/) > indent); j += 1) body.push(lines[j]);
    out.push(body.join('\n'));
  }
  return out;
}

// The text of one job: from its key under jobs: to the next key at the same depth.
function jobText(text, name) {
  const lines = text.split('\n');
  const start = lines.indexOf(`  ${name}:`);
  assert.ok(start > lines.indexOf('jobs:') && lines.indexOf('jobs:') >= 0, `job ${name}`);
  let end = start + 1;
  while (end < lines.length && !/^ {2}\S/.test(lines[end])) end += 1;
  return lines.slice(start, end).join('\n');
}

const expressions = (text) => [...text.matchAll(/\$\{\{\s*(.*?)\s*\}\}/g)].map((m) => m[1]);
const stepNames = (text) => [...text.matchAll(/^\s+- name: (.+)$/gm)].map((m) => m[1]);

test('the reader finds block and single-line scripts, and an expression inside one (positive control)', () => {
  const sample = ['jobs:', '  a:', '    steps:', '      - name: one', '        run: |', '          echo "${{ github.ref_name }}"', '          echo two', '      - run: echo ${{ github.event.head_commit.message }}', '  b:', '    steps:', '      - run: echo ok'].join('\n');
  const blocks = runBlocks(sample);
  assert.equal(blocks.length, 3);
  assert.equal(blocks.filter((b) => b.includes('${{')).length, 2);
  assert.match(blocks[0], /echo two/);
  assert.doesNotMatch(jobText(sample, 'a'), /echo ok/);
  assert.match(jobText(sample, 'b'), /echo ok/);
});

test('triggers: a version tag publishes; the working branch, a pull request on release files and a run by hand only build', () => {
  const on = WORKFLOW.slice(WORKFLOW.indexOf('\non:\n'), WORKFLOW.indexOf('\npermissions:\n'));
  assert.match(on, /^ {2}push:\n {4}tags: \['v\*\.\*\.\*'\]\n {4}branches: \[claude\/elegant-ptolemy-hofhze\]\n/m);
  assert.match(on, /^ {2}pull_request:\n {4}paths:\n/m);
  for (const p of ['.github/workflows/release.yml', 'scripts/release-server.sh', 'server/**', 'src/**', 'persona/**', 'policy/**', 'tests/smoke/**', 'package-lock.json']) assert.ok(on.includes(`      - ${p}\n`), p);
  assert.match(on, /^ {2}workflow_dispatch:$/m);
  assert.doesNotMatch(on, /pull_request_target|workflow_run|schedule|release:/);
  // Only the publish job is tied to a tag, and it needs the build job, which holds the tests and the smoke test.
  const publish = jobText(WORKFLOW, 'publish');
  assert.match(publish, /^ {4}needs: build$/m);
  assert.match(publish, /^ {4}if: github\.event_name == 'push' && startsWith\(github\.ref, 'refs\/tags\/v'\)$/m);
  assert.doesNotMatch(jobText(WORKFLOW, 'build'), /^ {4}if:/m, 'the build job runs for every trigger');
  assert.deepEqual([...WORKFLOW.matchAll(/^ {2}([A-Za-z_-]+):$/gm)].map((m) => m[1]).filter((n) => !['push', 'pull_request', 'workflow_dispatch', 'contents', 'run', 'group'].includes(n)), ['build', 'publish'], 'two jobs');
});

test('permissions: read-only at the top, contents: write in the publish job only, and no secret but the run token there', () => {
  assert.match(WORKFLOW, /^permissions:\n {2}contents: read\n\n/m);
  assert.equal([...WORKFLOW.matchAll(/^\s*permissions:/gm)].length, 2);
  // Comment lines aside (the header explains the one write permission in words).
  const yaml = WORKFLOW.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
  assert.equal([...yaml.matchAll(/:\s*write\b/g)].length, 1);
  assert.doesNotMatch(yaml, /write-all|id-token|packages:|actions:/);
  assert.match(jobText(WORKFLOW, 'publish'), /^ {4}permissions:\n {6}contents: write\n/m);
  assert.doesNotMatch(jobText(WORKFLOW, 'build'), /permissions:|write/);
  assert.doesNotMatch(WORKFLOW, /secrets\./);
  assert.match('${{ secrets.DEPLOY_KEY }}', /secrets\./, 'positive control');
  const token = WORKFLOW.split('\n').filter((l) => /github\.token|GITHUB_TOKEN|GH_TOKEN/.test(l));
  assert.deepEqual(token.map((l) => l.trim()), ['GH_TOKEN: ${{ github.token }}']);
  assert.ok(jobText(WORKFLOW, 'publish').includes('GH_TOKEN: ${{ github.token }}'), 'in the publish job');
});

test('actions: only actions/checkout at the full SHA tests.yml uses, without stored credentials', () => {
  const uses = [...WORKFLOW.matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)].map((m) => m[1]);
  assert.deepEqual(uses, [CHECKOUT, CHECKOUT]);
  const inTests = [...new Set([...read('.github', 'workflows', 'tests.yml').matchAll(/uses:\s*(\S+)/g)].map((m) => m[1]))];
  assert.deepEqual(inTests, [CHECKOUT], 'the same pin as tests.yml');
  assert.equal([...WORKFLOW.matchAll(/uses: \S+ # v[0-9.]+\n {8}with:\n {10}persist-credentials: false\n/g)].length, 2);
  assert.doesNotMatch(WORKFLOW, /docker:\/\/|container:|services:/);
});

test('nothing from the event is written into a script: expressions sit in env, if, outputs and concurrency only', () => {
  const blocks = runBlocks(WORKFLOW);
  assert.ok(blocks.length >= 8, 'positive control: the scripts were read');
  assert.ok(blocks.some((b) => b.includes('gh release create')), 'positive control: the publish script is among them');
  for (const b of blocks) assert.ok(!b.includes('${{'), b.split('\n')[0]);
  // Every expression in the file is one of these. None is the tag name, a branch name or other event text taken raw.
  const allowed = new Set(['github.ref', 'github.repository', 'github.token', 'steps.tag.outputs.version', 'steps.build.outputs.tarball_sha256', 'steps.build.outputs.installer_sha256',
    'needs.build.outputs.version', 'needs.build.outputs.tarball_sha256', 'needs.build.outputs.installer_sha256']);
  const found = expressions(WORKFLOW);
  assert.ok(found.length >= 10);
  for (const e of found) assert.ok(allowed.has(e), e);
  assert.doesNotMatch(WORKFLOW, /github\.(ref_name|head_ref|base_ref|event\.)|inputs\./);
  // The tag reaches the script as $REF and is checked there against the release tool's pattern; the publish job
  // checks the version it was handed the same way.
  const check = `=~ ${VERSION_RE.source} ]]`;
  assert.equal(WORKFLOW.split(check).length - 1, 2);
  const build = jobText(WORKFLOW, 'build');
  assert.match(build, /^ {10}REF: \$\{\{ github\.ref \}\}$/m);
  assert.ok(build.includes(`if ! [[ "$version" ${check}; then`));
  assert.ok(build.includes('version="${REF#refs/tags/}"'));
  assert.ok(jobText(WORKFLOW, 'publish').includes(`if ! [[ "$VERSION" ${check}; then`));
  for (const tag of ['v1.2.3', 'v0.1.0-rc.1']) assert.ok(VERSION_RE.test(tag), tag);
  for (const tag of ['v1.2.3.4', 'va.b.c', 'v1.2.3;x']) assert.ok(!VERSION_RE.test(tag), `${tag} passes the glob filter and stops at the check`);
});

test('the scripts run under bash with pipefail, stop on an unset variable, and the publish job checks the sha256 it was handed', () => {
  assert.match(WORKFLOW, /^defaults:\n {2}run:\n {4}shell: bash\n\n/m, 'bash by name: GitHub then adds -eo pipefail');
  assert.doesNotMatch(WORKFLOW, /^\s+shell:(?! bash$)/m, 'no step picks another shell');
  // The reader also returns an empty value for the `run:` key under `defaults:`; that one is not a script.
  const blocks = runBlocks(WORKFLOW).filter((b) => b !== '');
  assert.equal(runBlocks(WORKFLOW).length - blocks.length, 1);
  const multi = blocks.filter((b) => b.includes('\n'));
  assert.equal(multi.length, 5, 'positive control: the multi-line scripts were found');
  for (const b of multi) assert.equal(b.split('\n')[0].trim(), 'set -u', b.split('\n')[1]);
  for (const b of blocks.filter((x) => !x.includes('\n'))) assert.match(b, /^bash (scripts|tests\/smoke)\/[a-z-]+\.sh\b/, 'a single-line script only calls a .sh file, which sets its own options');
  for (const f of ['scripts/setup.sh', 'scripts/release-server.sh', 'tests/smoke/server-release-smoke.sh']) assert.match(read(f), /^set -euo pipefail$/m, f);
  const publish = jobText(WORKFLOW, 'publish');
  const check = 'if ! [[ "$WANT_TARBALL" =~ ^[0-9a-f]{64}$ && "$WANT_INSTALLER" =~ ^[0-9a-f]{64}$ ]]; then';
  assert.ok(publish.includes(check));
  assert.ok(publish.indexOf(check) < publish.indexOf('bash scripts/release-server.sh'), 'before anything is built');
  assert.ok(/^[0-9a-f]{64}$/.test('a'.repeat(64)) && !/^[0-9a-f]{64}$/.test(''), 'an empty output does not pass');
});

test('the reader takes a CRLF checkout of the workflow as the same text', () => {
  const crlf = WORKFLOW.replace(/\n/g, '\r\n');
  assert.ok(crlf.includes('\r\n') && !WORKFLOW.includes('\r'), 'positive control');
  assert.equal(crlf.replace(/\r\n/g, '\n'), WORKFLOW);
  assert.match(readFileSync(join(ROOT, 'tests', 'unit', 'release-workflow.test.mjs'), 'utf8'), /const read = \(\.\.\.p\) => readFileSync\(join\(ROOT, \.\.\.p\), 'utf8'\)\.replace\(\/\\r\\n\/g, '\\n'\);/);
});

test('before publishing: the offline tests on a tag, the build from a clean commit, the smoke test; then the same bytes are published', () => {
  const build = jobText(WORKFLOW, 'build');
  assert.deepEqual(stepNames(build), ['Read and check the tag', 'Install the private Node and the locked packages', 'Run the offline tests (tag only)', 'Build the release assets', 'Smoke test in a Debian 12 container']);
  assert.match(build, /- name: Run the offline tests \(tag only\)\n {8}if: steps\.tag\.outputs\.version != ''\n {8}run: \|\n {10}set -u\n {10}\.runtime\/node\/bin\/node tests\/run-files\.mjs tests\/e2e-own tests\/seam tests\/unit\n {10}\.runtime\/node\/bin\/node tests\/run-files\.mjs --provider anthropic tests\/e2e-own\n/);
  assert.ok(build.includes('bash scripts/setup.sh --runtime'));
  // With a version the release tool refuses a dirty tree (release-server.test.mjs), so the tag build is a commit.
  assert.ok(build.includes('bash scripts/release-server.sh --out "$RUNNER_TEMP/assets" --assets "$REPO" --version "$VERSION"'));
  assert.ok(build.includes(`sha256sum -c ${ASSET_TARBALL}.sha256`));
  assert.ok(build.includes('run: bash tests/smoke/server-release-smoke.sh "$RUNNER_TEMP/assets"'));
  assert.doesNotMatch(build, /continue-on-error|\|\| true/);
  assert.doesNotMatch(build, /gh release/, 'the build job publishes nothing');

  const publish = jobText(WORKFLOW, 'publish');
  assert.deepEqual(stepNames(publish), ['Install the private Node and the SDK', 'Build the assets again and compare them with the tested ones', 'Create the release']);
  assert.match(publish, /WANT_TARBALL: \$\{\{ needs\.build\.outputs\.tarball_sha256 \}\}/);
  assert.ok(publish.includes('if [ "${tarball%% *}" != "$WANT_TARBALL" ] || [ "${installer%% *}" != "$WANT_INSTALLER" ]; then'));
  assert.doesNotMatch(publish, /continue-on-error|\|\| true/);
  // An existing release stops the run; nothing here can replace or remove one.
  assert.ok(publish.indexOf('gh release view "$VERSION"') > 0 && publish.indexOf('gh release view "$VERSION"') < publish.indexOf('gh release create'));
  assert.ok(publish.includes(`gh release create "$VERSION" --repo "$REPO" --verify-tag --title "clo-server $VERSION" --notes-file ${ASSET_NOTES} ${ASSET_TARBALL} ${ASSET_TARBALL}.sha256 ${ASSET_INSTALLER}\n`));
  assert.doesNotMatch(WORKFLOW, /--clobber|gh release (upload|edit|delete)|--prerelease|--draft|git push|git tag/);
  assert.match('gh release upload v1 x --clobber', /--clobber|gh release (upload|edit|delete)/, 'positive control');
});

test('the workflow and the smoke script say what a green run does not show', () => {
  for (const part of ['It does not mean the server version', 'no systemd user service, no linger, no connection to QQ', 'It is not real QQ', 'acceptance']) assert.ok(WORKFLOW.includes(part), part);
  const bytes = readFileSync(join(ROOT, 'tests', 'smoke', 'server-release-smoke.sh'));
  assert.ok(bytes.every((x) => x < 128) && !bytes.includes(13), 'ASCII with LF');
  const smoke = bytes.toString('utf8');
  assert.equal(smoke.split('\n')[0], '#!/usr/bin/env bash');
  assert.ok(smoke.includes('set -euo pipefail'));
  for (const part of ['What it does not show:', 'a systemd user service', 'Nothing here is real QQ', 'debian:12 bash /smoke.sh --inside /assets', '--user "$uid:$gid"', ':/assets:ro', ':/opt/node:ro', '--verify-only',
    `bash "$installer" --file "$tarball" --dir "$work"`, 'bin/clo apply', 'bin/clo doctor --json', 'bin/clo status']) {
    assert.ok(smoke.includes(part), part);
  }
  // It installs from the three assets by their fixed names, as a user would, and as a normal user.
  for (const name of [ASSET_TARBALL, ASSET_INSTALLER]) assert.ok(smoke.includes(name), name);
  assert.ok(smoke.includes("[ \"$(id -u)\" -ne 0 ] || fail 'the smoke runs as a normal user"));
  assert.doesNotMatch(smoke, /--privileged|\bsudo\b|--cap-add|docker\.sock|CLO_[A-Z_]*(KEY|SECRET)|bin\/clo (start|run|install|mode)/);
  assert.match('docker run --privileged x', /--privileged/, 'positive control');
});

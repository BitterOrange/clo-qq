// Static checks on .github/workflows/release.yml and the smoke script it calls. The workflow itself has never run
// here: these read its text. They hold it to: one pinned action, a read-only token everywhere but the publish job, no
// secret, nothing from the event written into a script, the tag checked against the release tool's pattern, the tests
// (a job of their own, in the shards of tests.yml) and the smoke test before the release, and no way to replace an
// existing release. One test runs the tag check, the version check, the shard command and the release command of the
// workflow through bash, with a stub gh and a stub node; nothing is asked of GitHub.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ASSET_INSTALLER, ASSET_NOTES, ASSET_TARBALL, isPrerelease, VERSION_RE } from '../../src/tools/release-server.mjs';
import { ROOT } from './_cli-helper.mjs';

const LINUX_ONLY = process.platform === 'linux' ? false : 'Linux only: runs the workflow scripts through bash';

// The workflow files are not pinned to LF: a Windows checkout may hold them with CRLF, and the patterns below are
// written for LF.
const read = (...p) => readFileSync(join(ROOT, ...p), 'utf8').replace(/\r\n/g, '\n');
const WORKFLOW = read('.github', 'workflows', 'release.yml');
const TESTS_YML = read('.github', 'workflows', 'tests.yml');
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

// The text of one job: from its key under jobs: to the next key at the same depth. A comment line at that depth
// belongs to the job after it, so it ends this one too.
function jobText(text, name) {
  const lines = text.split('\n');
  const start = lines.indexOf(`  ${name}:`);
  assert.ok(start > lines.indexOf('jobs:') && lines.indexOf('jobs:') >= 0, `job ${name}`);
  let end = start + 1;
  while (end < lines.length && !/^ {2}\S/.test(lines[end])) end += 1;
  return lines.slice(start, end).join('\n');
}

// The rows of a job's matrix, as written: the `- { ... }` lines under include:, comment lines left out.
const matrixRows = (job) => job.split('\n').filter((l) => /^ {10}- \{ .* \}$/.test(l)).map((l) => l.trim());
// One row read into its fields. The values here are plain words, numbers and quoted labels; nothing else is accepted.
function rowFields(row) {
  const out = {};
  const body = /^- \{ (.*) \}$/.exec(row)[1];
  const re = /(\w+): (?:'([^']*)'|([^,']+))(?:, |$)/y;
  let m;
  let at = 0;
  while (at < body.length) {
    re.lastIndex = at;
    m = re.exec(body);
    assert.ok(m, `matrix row not understood at ${at}: ${row}`);
    out[m[1]] = m[2] ?? m[3];
    at = re.lastIndex;
  }
  return out;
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
  assert.ok(on.includes("\n  push:\n    # GitHub's filter patterns, not regular expressions: + is \"one or more of the character before\", . is a dot.\n    tags: ['v[0-9]+.[0-9]+.[0-9]+', 'v[0-9]+.[0-9]+.[0-9]+-rc[0-9]+']\n    branches: [claude/elegant-ptolemy-hofhze]\n"));
  assert.doesNotMatch(on, /v\*/, 'no wildcard tag filter');
  assert.match(on, /^ {2}pull_request:\n {4}paths:\n/m);
  for (const p of ['.github/workflows/release.yml', 'scripts/release-server.sh', 'server/**', 'src/**', 'persona/**', 'policy/**', 'tests/smoke/**', 'package-lock.json']) assert.ok(on.includes(`      - ${p}\n`), p);
  assert.match(on, /^ {2}workflow_dispatch:$/m);
  assert.doesNotMatch(on, /pull_request_target|workflow_run|schedule|release:/);
  // The publish job is tied to a pushed tag, and it needs the build job (the smoke test) and the tests job (every
  // shard). The tests job runs for any tag ref, so wherever the publish job runs, the tests ran.
  const publish = jobText(WORKFLOW, 'publish');
  assert.match(publish, /^ {4}needs: \[build, tests\]$/m);
  assert.equal([...WORKFLOW.matchAll(/^\s+needs:/gm)].length, 1, 'no other job waits for anything');
  assert.match(publish, /^ {4}if: github\.event_name == 'push' && startsWith\(github\.ref, 'refs\/tags\/v'\)$/m);
  assert.match(jobText(WORKFLOW, 'tests'), /^ {4}if: startsWith\(github\.ref, 'refs\/tags\/'\)$/m);
  assert.ok('refs/tags/v1.0.0'.startsWith('refs/tags/') && !'refs/heads/v1.0.0'.startsWith('refs/tags/'), 'a tag ref the publish job takes is one the tests job takes');
  assert.doesNotMatch(jobText(WORKFLOW, 'build'), /^ {4}if:/m, 'the build job runs for every trigger');
  assert.doesNotMatch(WORKFLOW, /always\(\)|failure\(\)|cancelled\(\)|!cancelled/, 'no status function: a failed or skipped needed job skips the publish job');
  assert.deepEqual([...WORKFLOW.matchAll(/^ {2}([A-Za-z_-]+):$/gm)].map((m) => m[1]).filter((n) => !['push', 'pull_request', 'workflow_dispatch', 'contents', 'run', 'group'].includes(n)), ['tests', 'build', 'publish'], 'three jobs');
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
  assert.doesNotMatch(jobText(WORKFLOW, 'tests'), /permissions:|write|GH_TOKEN|github\.token/);
  assert.doesNotMatch(WORKFLOW, /secrets\./);
  assert.match('${{ secrets.DEPLOY_KEY }}', /secrets\./, 'positive control');
  const token = WORKFLOW.split('\n').filter((l) => /github\.token|GITHUB_TOKEN|GH_TOKEN/.test(l));
  assert.deepEqual(token.map((l) => l.trim()), ['GH_TOKEN: ${{ github.token }}']);
  assert.ok(jobText(WORKFLOW, 'publish').includes('GH_TOKEN: ${{ github.token }}'), 'in the publish job');
});

test('actions: only actions/checkout at the full SHA tests.yml uses, without stored credentials', () => {
  const uses = [...WORKFLOW.matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)].map((m) => m[1]);
  assert.deepEqual(uses, [CHECKOUT, CHECKOUT, CHECKOUT]);
  const inTests = [...new Set([...TESTS_YML.matchAll(/uses:\s*(\S+)/g)].map((m) => m[1]))];
  assert.deepEqual(inTests, [CHECKOUT], 'the same pin as tests.yml');
  assert.equal([...WORKFLOW.matchAll(/uses: \S+ # v[0-9.]+\n {8}with:\n {10}persist-credentials: false\n/g)].length, 3);
  assert.doesNotMatch(WORKFLOW, /docker:\/\/|container:|services:/);
});

test('nothing from the event is written into a script: expressions sit in env, if, outputs and concurrency only', () => {
  const blocks = runBlocks(WORKFLOW);
  assert.ok(blocks.length >= 8, 'positive control: the scripts were read');
  assert.ok(blocks.some((b) => b.includes('gh release create')), 'positive control: the publish script is among them');
  for (const b of blocks) assert.ok(!b.includes('${{'), b.split('\n')[0]);
  // Every expression in the file is one of these. None is the tag name, a branch name or other event text taken raw.
  const allowed = new Set(['github.ref', 'github.repository', 'github.token', 'steps.tag.outputs.version', 'steps.build.outputs.tarball_sha256', 'steps.build.outputs.installer_sha256',
    'needs.build.outputs.version', 'needs.build.outputs.tarball_sha256', 'needs.build.outputs.installer_sha256',
    // Constants written in this file's own matrix, not event text.
    'matrix.provider', 'matrix.shard', 'matrix.of', 'matrix.paths']);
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
  for (const tag of ['v1.0.0', 'v1.0.0-rc1', 'v0.1.0-rc12']) assert.ok(VERSION_RE.test(tag), tag);
  for (const tag of ['v01.2.3', 'v1.2.3-rc0', 'v1.2.3-rc01']) assert.ok(!VERSION_RE.test(tag), `${tag} passes the tag filter and stops at the check`);
  for (const tag of ['v1.0.0-rc.1', 'v1.0.0-beta', 'v1.0', 'v1.2.3.4', 'va.b.c', 'v1.2.3;x']) assert.ok(!VERSION_RE.test(tag), tag);
  assert.ok(WORKFLOW.includes("echo '::error::The tag is not a version like v1.0.0 or v1.0.0-rc1. Nothing is built.'"));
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

test('the tests job: the shards of the own-linux job of tests.yml, row for row, every one of them needed', () => {
  const job = jobText(WORKFLOW, 'tests');
  const own = jobText(TESTS_YML, 'own-linux');
  assert.deepEqual(stepNames(job), ['Install the private Node and the locked packages', 'Run the test files of this shard one at a time']);
  assert.ok(job.includes('        run: bash scripts/setup.sh --tests\n'));
  // The same rows, byte for byte: a change to the shards of tests.yml that is not made here fails this.
  const rows = matrixRows(job);
  assert.equal(rows.length, 4, 'positive control: the rows were read');
  assert.deepEqual(rows, matrixRows(own));
  // Together the rows cover every shard of each list once: K runs 1..N for one N per (provider, paths).
  const fields = rows.map(rowFields);
  const groups = new Map();
  for (const f of fields) {
    assert.deepEqual(Object.keys(f), ['label', 'provider', 'shard', 'of', 'paths'], JSON.stringify(f));
    assert.match(f.shard, /^[1-9]$/);
    assert.match(f.of, /^[1-9]$/);
    const key = `${f.provider}|${f.paths}|${f.of}`;
    groups.set(key, [...(groups.get(key) ?? []), Number(f.shard)]);
  }
  assert.deepEqual([...groups.keys()], ['openrouter|tests/e2e-own tests/seam tests/unit|2', 'anthropic|tests/e2e-own|2'], 'what the unsharded gate ran: everything on mock OpenRouter, e2e-own again on mock Anthropic');
  for (const [key, ks] of groups) assert.deepEqual(ks.sort(), Array.from({ length: Number(key.split('|')[2]) }, (_, i) => i + 1), key);
  // No shard may fail quietly, and one failing does not cancel the report of the others.
  assert.match(job, /^ {4}strategy:\n {6}fail-fast: false\n {6}matrix:\n {8}label: \[.*\]\n {8}include:\n/m);
  // The name holds no expression (a skipped job would show it as written), so GitHub names each shard after its
  // matrix values. The label list is one label per row, the same strings in the same order: an include row whose
  // label is not in the list would be an extra job, and a label without a row a job with nothing to run.
  assert.match(job, /^ {4}name: Release · tests$/m);
  for (const name of [...WORKFLOW.matchAll(/^ {4}name: (.*)$/gm)].map((m) => m[1])) assert.ok(!name.includes('${{'), name);
  assert.match('    name: Release · tests · ${{ matrix.label }}', /^ {4}name: .*\$\{\{/, 'positive control');
  const labels = [.../^ {8}label: \[(.*)\]$/m.exec(job)[1].matchAll(/'([^']*)'(?:, |$)/g)].map((m) => m[1]);
  assert.deepEqual(labels, fields.map((f) => f.label));
  assert.equal(new Set(labels).size, 4);
  assert.equal(`[${labels.map((l) => `'${l}'`).join(', ')}]`, /^ {8}label: (.*)$/m.exec(job)[1], 'the whole list was read');
  assert.doesNotMatch(job, /continue-on-error|\|\| true|max-parallel/);
  // The command is the one of tests.yml, with the matrix values taken from env.
  assert.ok(own.includes('run: .runtime/node/bin/node tests/run-files.mjs --provider ${{ matrix.provider }} --shard ${{ matrix.shard }}/${{ matrix.of }} ${{ matrix.paths }}'));
  assert.ok(job.includes(['        env:', '          PROVIDER: ${{ matrix.provider }}', '          SHARD: ${{ matrix.shard }}', '          OF: ${{ matrix.of }}', '          PATHS: ${{ matrix.paths }}', '        run: |', '          set -u',
    '          read -r -a paths <<< "$PATHS"', '          .runtime/node/bin/node tests/run-files.mjs --provider "$PROVIDER" --shard "$SHARD/$OF" "${paths[@]}"', ''].join('\n')));
});

test('before publishing: the offline tests on a tag, the build from a clean commit, the smoke test; then the same bytes are published', () => {
  const build = jobText(WORKFLOW, 'build');
  assert.deepEqual(stepNames(build), ['Read and check the tag', 'Install the private Node and the SDK', 'Build the release assets', 'Smoke test in a Debian 12 container']);
  assert.doesNotMatch(build, /run-files|--tests/, 'the tests are not in the build job');
  assert.equal(WORKFLOW.split('tests/run-files.mjs').length - 1, 1, 'the tests run in one place');
  assert.ok(build.includes('        run: bash scripts/setup.sh\n'));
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
  // A -rcN tag is published as a pre-release (so releases/latest does not serve it), any other as a normal release.
  // The two commands differ in that one flag only, and the branch is taken on the suffix of the checked version.
  const rest = `--title "clo-server $VERSION" --notes-file ${ASSET_NOTES} ${ASSET_TARBALL} ${ASSET_TARBALL}.sha256 ${ASSET_INSTALLER}\n`;
  const create = ['          if [[ "$VERSION" =~ -rc[1-9][0-9]*$ ]]; then', `            gh release create "$VERSION" --repo "$REPO" --verify-tag --prerelease ${rest.trimEnd()}`, '          else',
    `            gh release create "$VERSION" --repo "$REPO" --verify-tag ${rest.trimEnd()}`, '          fi', ''].join('\n');
  assert.ok(publish.endsWith(create), 'the release is created last, as a pre-release for -rcN only');
  assert.equal(WORKFLOW.split('gh release create').length - 1, 2);
  assert.equal(WORKFLOW.split('\n').filter((l) => !/^\s*#/.test(l) && l.includes('--prerelease')).length, 1);
  // The suffix test in the script agrees with the release tool on which versions are pre-releases.
  for (const [tag, pre] of [['v1.0.0', false], ['v1.0.0-rc1', true], ['v12.3.4-rc10', true], ['v1.0.0', false]]) {
    assert.equal(/-rc[1-9][0-9]*$/.test(tag), pre, tag);
    assert.equal(isPrerelease(tag), pre, tag);
  }
  assert.doesNotMatch(WORKFLOW, /--clobber|gh release (upload|edit|delete)|--draft|--latest|git push|git tag/);
  assert.match('gh release upload v1 x --clobber', /--clobber|gh release (upload|edit|delete)/, 'positive control');
});

// The scripts themselves, run the way the runner runs them (bash --noprofile --norc -eo pipefail), so the bash
// reading of the pattern is the one tested: the tag check of the build job, the version check of the publish job up to
// its first refusal, and the release command with a gh that only records its arguments.
test('run through bash: only vX.Y.Z and vX.Y.Z-rcN pass the tag and version checks, and only -rcN is created with --prerelease', { skip: LINUX_ONLY }, () => {
  const dedent = (b) => b.split('\n').map((l) => l.replace(/^ {10}/, '')).join('\n');
  const blocks = runBlocks(WORKFLOW).map(dedent);
  const one = (part) => {
    const hit = blocks.filter((b) => b.includes(part));
    assert.equal(hit.length, 1, part);
    return hit[0];
  };
  const tagCheck = one('version="${REF#refs/tags/}"');
  const versionCheck = one('No valid version came from the build job');
  const create = one('gh release create');
  const shard = one('tests/run-files.mjs');
  const base = mkdtempSync(join(tmpdir(), 'clo-release-wf-'));
  try {
    const bin = join(base, 'bin');
    mkdirSync(bin);
    mkdirSync(join(base, 'assets'));
    // The private Node of the shard command: it records its arguments, one per bracket, and fails when told to.
    mkdirSync(join(base, '.runtime', 'node', 'bin'), { recursive: true });
    writeFileSync(join(base, '.runtime', 'node', 'bin', 'node'), '#!/bin/bash\nprintf \'[%s]\' "$@" >> "$STUB_NODE_LOG"\nprintf \'\\n\' >> "$STUB_NODE_LOG"\nexit "${STUB_NODE_EXIT:-0}"\n');
    chmodSync(join(base, '.runtime', 'node', 'bin', 'node'), 0o755);
    // gh: "release view" finds nothing; anything else is recorded, one argument per bracket.
    writeFileSync(join(bin, 'gh'), '#!/bin/bash\nif [ "$1 $2" = "release view" ]; then exit 1; fi\nprintf \'[%s]\' "$@" >> "$STUB_GH_LOG"\nprintf \'\\n\' >> "$STUB_GH_LOG"\n');
    chmodSync(join(bin, 'gh'), 0o755);
    const run = (script, env) => spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', script], { cwd: base, encoding: 'utf8', timeout: 60000, env: { PATH: `${bin}:${process.env.PATH}`, ...env } });
    const output = join(base, 'output');
    const good = ['v1.0.0', 'v1.0.0-rc1', 'v0.0.0', 'v10.20.30', 'v10.20.30-rc12'];
    const bad = ['v1.0.0-rc.1', 'v1.0.0-rc0', 'v1.0.0-rc01', 'v01.0.0', 'v1.00.0', 'v1.0', 'v1.0.0.0', 'v1.0.0-beta', 'v1.0.0-rc', 'v1.0.0-', 'v1.0.0-RC1', 'V1.0.0', '1.0.0', 'v1.0.0-rc1-rc2',
      'v1.0.0-rc1\n', 'v1.0.0\n', 'v1.0.0\nv2.0.0', ' v1.0.0', 'v1.0.0-rc1 ', 'v1.0.0 --prerelease', 'v1.0.0;id', ''];
    for (const tag of [...good, ...bad]) {
      const ok = good.includes(tag);
      assert.equal(VERSION_RE.test(tag), ok, `the release tool on ${JSON.stringify(tag)}`);
      // The build job: a tag ref gives the version or stops the job.
      writeFileSync(output, '');
      const a = run(tagCheck, { REF: `refs/tags/${tag}`, GITHUB_OUTPUT: output });
      assert.equal(a.status, ok ? 0 : 1, `tag check on ${JSON.stringify(tag)}: ${a.stderr}`);
      assert.equal(readFileSync(output, 'utf8'), ok ? `version=${tag}\n` : '', JSON.stringify(tag));
      if (!ok) assert.match(a.stdout, /^::error::The tag is not a version/);
      // The publish job: a bad version stops at the first check; a good one gets past it and stops at the sha256
      // check, since none is handed in here. Nothing is built either way.
      const b = run(versionCheck, { VERSION: tag, REPO: 'owner/name', WANT_TARBALL: '', WANT_INSTALLER: '', RUNNER_TEMP: base });
      assert.equal(b.status, 1, JSON.stringify(tag));
      assert.match(b.stdout, ok ? /^::error::No sha256 of the tested assets/ : /^::error::No valid version came from the build job/, JSON.stringify(tag));
    }
    // A branch push or a run by hand has no version, and that is not an error in the build job.
    writeFileSync(output, '');
    assert.equal(run(tagCheck, { REF: 'refs/heads/v1.0.0-rc.1', GITHUB_OUTPUT: output }).status, 0);
    assert.equal(readFileSync(output, 'utf8'), 'version=\n');
    // The shard command, for every row of the matrix: the runner gets the provider, K/N and each path as its own
    // argument, and its failure is the step's failure.
    const nodeLog = join(base, 'node.log');
    const rows = matrixRows(jobText(WORKFLOW, 'tests')).map(rowFields);
    assert.equal(rows.length, 4);
    for (const f of rows) {
      rmSync(nodeLog, { force: true });
      const env = { PROVIDER: f.provider, SHARD: f.shard, OF: f.of, PATHS: f.paths, STUB_NODE_LOG: nodeLog };
      const s = run(shard, env);
      assert.equal(s.status, 0, s.stderr);
      assert.equal(readFileSync(nodeLog, 'utf8'), `[tests/run-files.mjs][--provider][${f.provider}][--shard][${f.shard}/${f.of}]${f.paths.split(' ').map((x) => `[${x}]`).join('')}\n`, f.label);
      assert.equal(run(shard, { ...env, STUB_NODE_EXIT: '1' }).status, 1, 'a failing shard fails the step');
      const { PATHS: _, ...unset } = env;
      assert.notEqual(run(shard, unset).status, 0, 'set -u: a missing value stops the step');
    }
    // The release command, for the versions that pass.
    const log = join(base, 'gh.log');
    for (const tag of good) {
      rmSync(log, { force: true });
      const c = run(create, { VERSION: tag, REPO: 'owner/name', GH_TOKEN: 'stub', RUNNER_TEMP: base, STUB_GH_LOG: log });
      assert.equal(c.status, 0, c.stderr);
      const flag = isPrerelease(tag) ? '[--prerelease]' : '';
      assert.equal(readFileSync(log, 'utf8'), `[release][create][${tag}][--repo][owner/name][--verify-tag]${flag}[--title][clo-server ${tag}][--notes-file][${ASSET_NOTES}][${ASSET_TARBALL}][${ASSET_TARBALL}.sha256][${ASSET_INSTALLER}]\n`, tag);
    }
    assert.ok(isPrerelease('v1.0.0-rc1') && !isPrerelease('v1.0.0'), 'both branches were taken');
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('the workflow and the smoke script say what a green run does not show', () => {
  for (const part of ['is published as a GitHub pre-release', 'A pre-release is never "latest"', 'returns 404 until a final release exists', 'It does not mean the server version', 'no systemd user service, no linger, no connection to QQ', 'It is not real QQ', 'acceptance']) assert.ok(WORKFLOW.includes(part), part);
  const bytes = readFileSync(join(ROOT, 'tests', 'smoke', 'server-release-smoke.sh'));
  assert.ok(bytes.every((x) => x < 128) && !bytes.includes(13), 'ASCII with LF');
  const smoke = bytes.toString('utf8');
  assert.equal(smoke.split('\n')[0], '#!/usr/bin/env bash');
  assert.ok(smoke.includes('set -euo pipefail'));
  for (const part of ['What it does not show:', 'a systemd user service', 'Nothing here is real QQ', 'debian:12 bash /smoke.sh --inside /assets', '--user "$uid:$gid"', ':/assets:ro', ':/opt/node:ro', '--verify-only',
    'bash "$installer" --file "$tarball"\n', 'bash "$installer" --file "$tarball" --unpack-only --dir "$side" --no-next-steps\n', 'clo="$HOME/.local/bin/clo"\n', '"$clo" apply\n', 'out="$("$clo" doctor --json)"\n', '"$clo" status\n',
    // It installs under a home of its own, never under the home of whoever runs it, and with no XDG variable left over.
    'export HOME="$work/home"\n', 'unset XDG_DATA_HOME XDG_CONFIG_HOME XDG_STATE_HOME\n', 'Nothing of this layout has run on a real server', 'clo upgrade or clo move',
    // What it asserts about the layout: the marker, current, the modes, an untouched release, a refused second install.
    `[ "$(cat "$base/clo-base.json")" = '{"layout":"xdg","v":1}' ]`, '[ "$(readlink "$clo")" = "$base/current/bin/clo" ]', '[ "$(mode_of "$d")" = 700 ]', '[ -n "$before" ] && [ "$before" = "$after" ]', '[ "$code" -eq 1 ] || fail "a second install gave exit $code, not 1"']) {
    assert.ok(smoke.includes(part), part);
  }
  // It installs from the three assets by their fixed names, as a user would, and as a normal user.
  for (const name of [ASSET_TARBALL, ASSET_INSTALLER]) assert.ok(smoke.includes(name), name);
  assert.ok(smoke.includes("[ \"$(id -u)\" -ne 0 ] || fail 'the smoke runs as a normal user"));
  assert.doesNotMatch(smoke, /--privileged|\bsudo\b|--cap-add|docker\.sock|CLO_[A-Z_]*(KEY|SECRET)|(bin\/clo|"\$clo") (start|run|install|mode|upgrade|move)\b/);
  assert.match('"$clo" install --start', /(bin\/clo|"\$clo") (start|run|install|mode|upgrade|move)\b/, 'positive control: a command that starts or installs the service would be caught');
  assert.match('docker run --privileged x', /--privileged/, 'positive control');
});

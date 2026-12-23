// Says whether the checked-out commit asks for a release (user's decision, 2026-12-23), for the build job of
// .github/workflows/release.yml on a push to the working branch.
//   node src/tools/release-request.mjs
// A release request is a commit that changes .github/release-request, and nothing else, to
//   version: vX.Y.Z or vX.Y.Z-rcN
//   kind: prerelease or final, which must agree with the version
//   parent: the full SHA of that commit's own parent
// after any leading # lines. On such a commit the version is printed on stdout and the run goes on to test, tag and
// publish that commit. A commit that does not change the file, or leaves it at "version: none", asks for nothing:
// nothing is printed and the exit code is 0. A commit that changes the file to anything else is a request with a
// defect: exit code 1, and nothing is built.
// The parent line ties the text to one commit: brought to another place by a merge, a cherry-pick or a revert it no
// longer names its parent. The kind line keeps a dropped -rcN from turning a pre-release into a final release.
// Offline: it reads the commit with git and asks nothing of any server. Whether the version is tagged already is
// found where the tag is made. It imports nothing of the project, so nothing else can stop it from starting.
import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REQUEST_FILE = '.github/release-request';
export const NO_REQUEST = 'version: none';
// The release tool's pattern (src/tools/release-server.mjs VERSION_RE); a test holds the two to the same source.
export const VERSION_RE = /^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-rc[1-9][0-9]*)?$/;
const KEYS = Object.freeze(['version', 'kind', 'parent']);
export const kindOf = (version) => (/-rc[1-9][0-9]*$/.test(version) ? 'prerelease' : 'final');

export class RequestError extends Error {}

/** The file's text -> null for "version: none", else { version, kind, parent } as written. Anything else throws. */
export function parseRequest(text) {
  if (typeof text !== 'string' || /[^\x20-\x7e\n]/.test(text)) throw new RequestError(`${REQUEST_FILE} must be plain ASCII with LF line ends`);
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  const first = lines.findIndex((l) => !l.startsWith('#'));
  const body = first === -1 ? [] : lines.slice(first);
  if (body.length === 1 && body[0] === NO_REQUEST) return null;
  if (body.length !== KEYS.length) throw new RequestError(`${REQUEST_FILE} must hold "${NO_REQUEST}", or the three lines version, kind and parent, after any # lines`);
  const out = {};
  for (const [i, key] of KEYS.entries()) {
    if (!body[i].startsWith(`${key}: `)) throw new RequestError(`line ${i + 1} of the request must start with "${key}: "`);
    out[key] = body[i].slice(key.length + 2);
  }
  return out;
}

/**
 * parents: the full SHAs of the head commit's parents. changed: the paths the head commit changes against its first
 * parent, or null when it has none. text: the file in the head commit, or null when it is not there.
 * -> the version to release, or null when nothing is asked for. A request with a defect throws.
 */
export function decide({ parents, changed, text }) {
  if (!Array.isArray(changed) || !changed.includes(REQUEST_FILE) || text === null) return null;
  const request = parseRequest(text);
  if (request === null) return null;
  if (parents.length !== 1) throw new RequestError('a release request commit has exactly one parent: a merge cannot ask for a release');
  if (changed.length !== 1) throw new RequestError(`a release request commit changes ${REQUEST_FILE} and nothing else`);
  if (!VERSION_RE.test(request.version)) throw new RequestError('the requested version is not like v1.0.0 or v1.0.0-rc1');
  if (request.kind !== kindOf(request.version)) throw new RequestError(`kind must be "${kindOf(request.version)}" for this version: -rcN is a prerelease, anything else is final`);
  if (!/^[0-9a-f]{40}$/.test(request.parent) || request.parent !== parents[0]) throw new RequestError('parent must be the full SHA of this commit\'s own parent: the request was written for another commit');
  return request.version;
}

// git gets what it needs to start and nothing else of the caller's environment (tests/unit/test-spawn-env.test.mjs).
const GIT_ENV_KEYS = Object.freeze(['PATH', 'HOME', 'SystemRoot', 'USERPROFILE', 'TEMP', 'TMP', 'PATHEXT', 'ComSpec']);
const gitEnv = (env) => ({ ...Object.fromEntries(GIT_ENV_KEYS.filter((k) => typeof env[k] === 'string').map((k) => [k, env[k]])), LC_ALL: 'C' });

function git(repo, args, env) {
  const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, windowsHide: true, env: gitEnv(env) });
  if (r.status !== 0) throw new RequestError(`git ${args[0]} failed`);
  return r.stdout;
}

/** What decide() needs, read from the commit itself and not from the working tree, so a checkout's line ends do not count. */
export function gather(repo, env = process.env) {
  // From the commit object itself: in a shallow checkout rev-list shows the boundary commit as having no parent,
  // and a request would then pass for an ordinary commit.
  const header = git(repo, ['cat-file', 'commit', 'HEAD'], env).split('\n\n')[0];
  const parents = header.split('\n').filter((l) => l.startsWith('parent ')).map((l) => l.slice('parent '.length));
  let changed = null;
  if (parents.length > 0) {
    try {
      changed = git(repo, ['diff', '--no-renames', '--name-only', '-z', parents[0], 'HEAD'], env).split('\0').filter(Boolean);
    } catch {
      throw new RequestError('the parent commit is not here: the checkout needs a depth of 2');
    }
  }
  const there = spawnSync('git', ['cat-file', '-e', `HEAD:${REQUEST_FILE}`], { cwd: repo, windowsHide: true, env: gitEnv(env) }).status === 0;
  return { parents, changed, text: there ? git(repo, ['show', `HEAD:${REQUEST_FILE}`], env) : null };
}

export function main({ repo = process.cwd(), env = process.env, out = (s) => process.stdout.write(`${s}\n`), err = (s) => process.stderr.write(`${s}\n`) } = {}) {
  const say = (line) => {
    err(line);
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${line}\n`);
  };
  try {
    const version = decide(gather(repo, env));
    if (version === null) {
      say('No release request on this commit.');
      return 0;
    }
    say(`Release request on this commit: ${version} (${kindOf(version)}).`);
    out(version);
    return 0;
  } catch (e) {
    if (!(e instanceof RequestError)) throw e;
    err(`::error::Release request refused: ${e.message}. Nothing is built.`);
    return 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main();

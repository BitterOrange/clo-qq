// Renders the system prompt from the persona files. Pure, apart from reading them and writeAtomic.
import { randomBytes } from 'node:crypto';
import { closeSync, fchmodSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { checkSentinels, sha256Hex } from './contentPolicy.js';
import { mkdirPrivate, PRIVATE_FILE_MODE, PRIVATE_MODES } from './private-fs.js';

// The policy block as it sits inside a rendered prompt, markers included. Null if not whole.
export function extractPolicySection(text, version) {
  const startMark = `<!-- clo-policy:${version} -->`;
  const endMark = `<!-- clo-policy-end:${version} -->`;
  const start = text.indexOf(startMark);
  const end = text.indexOf(endMark);
  if (start < 0 || end < start) return null;
  return text.slice(start, end + endMark.length);
}

export function renderWorkspace(repoRoot, effective) {
  const read = (name) => readFileSync(join(repoRoot, 'persona', name), 'utf8');
  const policy = readFileSync(effective.contentPolicy.policyFile, 'utf8');
  const agents = read('AGENTS.md');
  const soul = read('SOUL.md');
  const identity = read('IDENTITY.md');
  const version = effective.contentPolicy.version;
  if (sha256Hex(policy) !== effective.contentPolicy.sha256) throw new Error('content policy hash mismatch');
  const sentinels = checkSentinels(policy, version);
  if (!sentinels.ok) throw new Error(`content policy sentinels: ${sentinels.reason}`);

  const agentsFile = `${policy}\n\n${agents}`;
  const systemPrompt = `${policy}\n\n${agents}\n${soul}\n${identity}`;
  return {
    files: { 'AGENTS.md': agentsFile, 'SOUL.md': soul, 'IDENTITY.md': identity },
    systemPrompt,
    hashes: {
      policy: sha256Hex(policy),
      agents: sha256Hex(agentsFile),
      soul: sha256Hex(soul),
      identity: sha256Hex(identity),
      systemPrompt: sha256Hex(systemPrompt),
    },
  };
}

// Off Windows the file is always 0600 once written, whatever the umask and whatever mode the file it replaces had: it
// may hold a token, a raw ID or a key name. A stricter mode such as 0400 is not kept, since the project must still be
// able to read and rewrite the file. A folder it has to create is 0700. Windows is unchanged.
export function writeAtomic(path, text) {
  if (PRIVATE_MODES) mkdirPrivate(dirname(path));
  else mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  const fd = PRIVATE_MODES ? openSync(tmp, 'wx', PRIVATE_FILE_MODE) : openSync(tmp, 'w');
  try {
    // The umask can only take bits away; this makes the mode exact before any byte is written.
    if (PRIVATE_MODES) fchmodSync(fd, PRIVATE_FILE_MODE);
    writeSync(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  // A reader holding the file can make the rename fail briefly on Windows.
  for (let attempt = 0; ; attempt += 1) {
    try {
      renameSync(tmp, path);
      return;
    } catch (err) {
      if (attempt >= 5 || !['EPERM', 'EACCES', 'EBUSY'].includes(err.code)) {
        rmSync(tmp, { force: true });
        throw err;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
}

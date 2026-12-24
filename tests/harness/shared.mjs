// What every harness and test shares: fake IDs and Keys, temp folders, waits, and checks on what was sent.
// Nothing here starts a process.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanChildEnv } from './clean-env.mjs';
import { IS_WINDOWS, NODE, pidAliveLinux } from './platform.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(HERE, '..', '..');
export { NODE };
export const FAKE_MODEL_KEY = 'sk-or-v1-FAKE-KEY-FOR-LOCAL-MOCK-ONLY';
export const FAKE_QQ_SECRET = 'FAKE-QQ-SECRET-FOR-LOCAL-MOCK-ONLY';
export const APP_ID = 'FAKEAPPID000111';
export const GROUP_A = 'GROUPAAAA11112222333344445555AAAA';
export const GROUP_B = 'GROUPBBBB11112222333344445555BBBB';
export const OWNER = 'OWNERMEMBER1111222233334444555566';
export const MEMBER = 'PLAINMEMBER1111222233334444555566';
export const MEMBER2 = 'OTHERMEMBER1111222233334444555566';
export const BOT_MEMBER = 'BOTMEMBERID11112222333344445555BB';
export const PRIMARY_ID = 'anthropic/claude-opus-5.5';
export const DECISION_ID = 'anthropic/claude-haiku-5.5';
export const TERMINAL = new Set(['ignored', 'stale', 'merged', 'paused', 'dry_run', 'skipped', 'completed', 'silent',
  'policy_dropped', 'failed', 'restart_dropped', 'crash_unknown']);


export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function until(cond, what, timeoutMs = 60000, stepMs = 100) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await cond();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out after ${timeoutMs} ms waiting for ${what}`);
    await sleep(stepMs);
  }
}

export function allocPort() {
  return new Promise((res, rej) => {
    const s = createServer();
    s.once('error', rej);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => res(port));
    });
  });
}

export function deepMerge(a, b) {
  if (Array.isArray(b) || typeof b !== 'object' || b === null) return b;
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) {
    out[k] = typeof out[k] === 'object' && out[k] !== null && !Array.isArray(out[k]) ? deepMerge(out[k], v) : v;
  }
  return out;
}


export function makeTmp(label) {
  const tmp = mkdtempSync(join(tmpdir(), `clo-e2e-${label}-`));
  for (const d of ['temp', 'appdata/Roaming', 'appdata/Local']) mkdirSync(join(tmp, d), { recursive: true });
  return tmp;
}

export function cleanupTmp(tmp) {
  try {
    rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    // A locked file in temp is not worth failing a test over.
  }
}

export function readJsonl(path) {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

export function pidAlive(pid) {
  if (!IS_WINDOWS) return pidAliveLinux(pid);
  const r = spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/NH', '/FO', 'CSV'], { cwd: tmpdir(), env: cleanChildEnv(), encoding: 'utf8', windowsHide: true });
  return r.stdout.includes(`"${pid}"`);
}

// R4: every model call carries the locked model, the output cap, the effort, and no fallback list.
export function assertAgentRequest(rec) {
  assert.equal(rec.body.model, PRIMARY_ID);
  assert.equal(rec.body.max_completion_tokens ?? rec.body.max_tokens, 3000);
  if (rec.body.reasoning) assert.equal(rec.body.reasoning.effort, 'low');
  assert.equal(rec.body.fallbacks, undefined);
  assert.equal(rec.body.models, undefined);
}

export function assertDecisionRequest(rec) {
  assert.equal(rec.body.model, DECISION_ID);
  assert.equal(rec.body.stream, false);
  assert.equal(rec.body.max_tokens, 200);
  assert.deepEqual(rec.body.reasoning, { effort: 'none' });
  assert.equal(rec.body.tools, undefined);
}

// R3: run last. Each message POST maps to one row in a settled send state, carries msg_id, and msg_seq only rises.
export function assertEveryPostLegal(s, { minPosts = 1 } = {}) {
  const posts = s.postBodies();
  assert.ok(posts.length >= minPosts, `positive control: this stack did post (${posts.length})`);
  const bySha = new Map();
  for (const r of s.allSends()) {
    if (!['sent', 'failed', 'uncertain'].includes(r.state)) continue;
    const list = bySha.get(r.text_sha) ?? [];
    list.push(r);
    bySha.set(r.text_sha, list);
  }
  const lastSeq = new Map();
  for (const p of posts) {
    assert.ok(p.msg_id, 'msg_id is always present');
    assert.equal(p.msg_type, 0);
    const sha = createHash('sha256').update(p.content, 'utf8').digest('hex');
    const list = bySha.get(sha);
    assert.ok(list?.length, 'a sends row exists for this POST');
    const row = list.shift();
    // Everything goes to a group, except the one fixed line a private message gets, which goes to its sender.
    assert.match(p.path, row.kind === 'dm_notice' ? /^\/v2\/users\/[^/]+\/messages$/ : /^\/v2\/groups\/[^/]+\/messages$/);
    assert.equal(row.msg_seq, p.msg_seq);
    assert.ok(p.msg_seq > (lastSeq.get(p.msg_id) ?? 0), 'msg_seq rises per msg_id');
    lastSeq.set(p.msg_id, p.msg_seq);
  }
}

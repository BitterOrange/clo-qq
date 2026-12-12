// Which layout this copy runs in: the repository (dev, private Node, both runtimes) or a server release (system Node,
// own runtime only). Nothing here starts a process.
import { existsSync } from 'node:fs';
import { join } from 'node:path';

// Written only by the release tool, so the repository never has it (.gitignore keeps a stray one out).
export const SERVER_MARKER = 'clo-server.json';
// The same range as package.json engines; a test holds the two and the launcher together.
export const NODE_ENGINES = '>=24.22.1 <25';
const NODE_MIN = [24, 22, 1];
// common.mjs imports this file, so test mode is read here directly (the same rule as isTestMode).

// 'server' when the release marker exists, or when scripts/ is missing: it is tracked in the repository and never
// shipped (NEVER_SHIPPED in src/tools/release-server.mjs), so deleting the marker or running src/cli/clo.mjs directly cannot put a release into the dev layout, where
// the Node gate is off and the private Node is expected. Test mode may ask for the server layout; nothing else can.
export function layoutOf(repoRoot, env = process.env) {
  if (env?.CLO_TEST_ROOT && env.CLO_TEST_LAYOUT === 'server') return 'server';
  if (existsSync(join(repoRoot, SERVER_MARKER))) return 'server';
  if (!existsSync(join(repoRoot, 'scripts'))) return 'server';
  return 'dev';
}

export const isServerLayout = (ctx) => layoutOf(ctx.paths.repoRoot, ctx.env) === 'server';

// Strict x.y.z only: anything else is outside the range.
export function nodeInEngines(version) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(version ?? ''));
  if (!m) return false;
  const v = m.slice(1).map(Number);
  if (v[0] !== NODE_MIN[0]) return false;
  if (v[1] !== NODE_MIN[1]) return v[1] > NODE_MIN[1];
  return v[2] >= NODE_MIN[2];
}

export const nodeGateMessage = (version) => `需要 Node 24（>=24.22.1 <25），现在是 ${version}。服务器版用系统的 Node，请先装好 Node 24。`;

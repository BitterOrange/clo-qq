// The pure workspace render (the system prompt and the persona files) and the atomic write.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildEffective } from '../../src/clo-plugin/lib/core/config.js';
import { renderWorkspace, writeAtomic } from '../../src/clo-plugin/lib/core/render.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');
const FIX = join(HERE, '..', 'fixtures', 'render');
const dir = mkdtempSync(join(tmpdir(), 'clo-render-'));
after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

const sample = () => JSON.parse(readFileSync(join(FIX, 'config.sample.json'), 'utf8'));
const LOCK = {
  primary: { id: 'anthropic/claude-opus-5.5', selector: 'opus-latest', price: { inputPerM: 5, outputPerM: 20, cacheReadPerM: 0.5, cacheWritePerM: 6.25 } },
  decision: { id: 'anthropic/claude-haiku-5.5', price: { inputPerM: 1, outputPerM: 5, cacheReadPerM: 0.1, cacheWritePerM: 1.25 } },
};
const PATHS = { repoRoot: 'C:\\fake repo', logsDir: 'C:\\fake repo\\.runtime\\logs', workspace: 'C:\\fake repo\\.runtime\\workspace', effectiveJson: 'C:\\fake repo\\.runtime\\clo\\effective.json', db: 'db', eventLog: 'log', systemPromptFile: 'sp' };
test('the workspace render is pure and carries no host path or ID', () => {
  const effective = buildEffective(sample(), { paths: { ...PATHS, repoRoot: ROOT }, modelsLock: LOCK, env: {} });
  const a = renderWorkspace(ROOT, effective);
  const b = renderWorkspace(ROOT, effective);
  assert.deepEqual(a, b);
  assert.deepEqual(Object.keys(a.files).sort(), ['AGENTS.md', 'IDENTITY.md', 'SOUL.md']);
  assert.ok(a.files['AGENTS.md'].includes('## 通道说明'));
  for (const text of [a.systemPrompt, ...Object.values(a.files)]) {
    assert.ok(!text.includes(ROOT));
    assert.ok(!text.includes('FAKE_GROUP_A'));
    assert.ok(!/C:\\/.test(text));
  }
});

test('writeAtomic replaces the file whole, makes directories, leaves no temp file, handles spaces', () => {
  const file = join(dir, 'a b', 'c.json');
  writeAtomic(file, 'one');
  assert.equal(readFileSync(file, 'utf8'), 'one');
  writeAtomic(file, 'two');
  assert.equal(readFileSync(file, 'utf8'), 'two');
  assert.deepEqual(readdirSync(dirname(file)), ['c.json']);
  assert.ok(existsSync(file));
});

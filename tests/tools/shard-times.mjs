// Rebuilds tests/shard-times.json, the per-file durations tests/run-files.mjs uses to balance --shard, from GitHub
// Actions job logs of the tests workflow. Each log has run-files' summary, one "PASS  tests/...  N s  ..." line per file.
//
// To refresh it: download the logs of one or two recent runs (the job page's "Download log archive", or
//   gh api repos/<owner>/<repo>/actions/jobs/<job id>/logs > <file>
// per job), keep them outside the repository, and run with the private Node
//   .runtime/node/bin/node tests/tools/shard-times.mjs \
//     --env linux-openrouter <run A Linux OpenRouter 1/2 log> <run A ... 2/2 log> <run B ...> \
//     --env linux-anthropic <Anthropic shard logs ...> \
//     --env windows <Windows shard logs ...> \
//     > tests/shard-times.json
// Give every shard of a run: a file missing from the logs gets the median time when assigned. Within one --env, a file seen
// in several logs (several runs) gets the mean. --base FILE keeps the keys of FILE that this call does not name.
// The logs are only read; nothing from them but test paths and seconds reaches the table.
import { readFileSync } from 'node:fs';
import { buildTable, readTable } from './shards.mjs';

const runs = [];
let key = null;
let base = {};
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 1) {
  const a = argv[i];
  if (a === '--env') {
    key = argv[++i];
    if (!/^[a-z0-9-]+$/.test(key ?? '')) {
      console.error('--env takes a key such as linux-openrouter, linux-anthropic or windows');
      process.exit(2);
    }
  } else if (a === '--base') base = readTable(argv[++i]);
  else if (a.startsWith('--')) {
    console.error(`Unknown option: ${a}`);
    process.exit(2);
  } else {
    if (!key) {
      console.error('Name --env before the logs.');
      process.exit(2);
    }
    runs.push({ key, text: readFileSync(a, 'utf8') });
  }
}
if (runs.length === 0) {
  console.error('Give at least one --env KEY with its log files.');
  process.exit(2);
}
process.stdout.write(`${JSON.stringify(buildTable(runs, base), null, 2)}\n`);

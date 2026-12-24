// Loopback stand-in for Perplexity's Search API. Records every request. Replies are scripted per test.
//
// Shapes come from the Search API reference (POST /search: { id, results: [{ title, url, snippet, date?,
// last_updated? }] }; errors as { error: { message, type, code } }). The probe ran once (2026-12-03, one sample, three
// requests with max_results 3, run with src/tools/perplexity-probe.mjs): every answer was HTTP 200 with the keys id and
// results only (no usage, cost or time field), 3 results each, every result with title, url, snippet and last_updated,
// date on 5 of 9. The default result here has both dates; tests that need the common case leave date out. The bot's own
// request (max_results 5) reached the real API once (test group, 2026-12-09, one sample): HTTP 200, 3 results. The error shapes are UNVERIFIED: none was seen; the 402 (out
// of credits) comes from the FAQ only, and what an empty balance really answers is not known.
//
// This mock has one route and is stricter than the real API on purpose. Anything but POST /search is a violation the
// test must see (`violations`): the project never reads a Key, a balance, usage or a model list from Perplexity. A
// search request is answered 400 when it is not exactly what the adapter may send: a Bearer Key, a JSON body with the
// two keys `query` (one string) and `max_results` (a small integer), and nothing else.
import { createServer } from 'node:http';
import { holdKeepAlive } from './keep-alive.mjs';

export const BODY_KEYS = Object.freeze(['query', 'max_results']);
// A marker a test can look for: provider error text must never reach QQ, a log, the database or an Error.
export const PERPLEXITY_ERROR_MARKER = 'PPLXERRORLEAKMARKER';
export const PERPLEXITY_ID_MARKER = 'PPLXIDLEAKMARKER';

const errorBody = (type, message, code) => ({ error: { message: `${message} ${PERPLEXITY_ERROR_MARKER}`, type, code } });

// Named steps. The 401 and 429 types are the reference's; the others are this mock's own guesses at the shape.
export const PERPLEXITY_STEPS = Object.freeze({
  bad400: () => ({ status: 400, body: errorBody('invalid_request', 'Invalid request.', 400) }),
  auth401: () => ({ status: 401, body: errorBody('unauthorized', 'Invalid API key.', 401) }),
  credits402: () => ({ status: 402, body: errorBody('insufficient_credits', 'Out of credits.', 402) }),
  forbidden403: () => ({ status: 403, body: errorBody('forbidden', 'Not allowed.', 403) }),
  rate429: () => ({ status: 429, body: errorBody('request_rate_limit_exceeded', 'Request rate limit exceeded, please try again later.', 429) }),
  error500: () => ({ status: 500, body: errorBody('internal_error', 'Internal error.', 500) }),
});
export const PERPLEXITY_STEP_NAMES = Object.freeze(Object.keys(PERPLEXITY_STEPS));

export const result = (over = {}) => ({ title: '示例标题', url: 'https://www.example.org/a', snippet: '示例正文。', date: '2026-11-30', last_updated: '2026-12-01', ...over });

// Why a request may not be answered as a search, or null.
function refusalOf(req, body) {
  const auth = req.headers.authorization;
  if (typeof auth !== 'string' || !/^Bearer \S+$/.test(auth)) return 'no_key';
  if (req.headers['x-api-key'] !== undefined) return 'x_api_key';
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return 'bad_json';
  const keys = Object.keys(body);
  const extra = keys.find((k) => !BODY_KEYS.includes(k));
  if (extra) return `field:${extra}`;
  if (keys.length !== BODY_KEYS.length) return 'missing_field';
  if (typeof body.query !== 'string' || body.query.trim() === '') return 'query';
  if (!Number.isInteger(body.max_results) || body.max_results < 1 || body.max_results > 20) return 'max_results';
  return null;
}

export async function startMockPerplexity() {
  const requests = [];
  const violations = [];
  let script = () => ({ results: [result()] });
  let counter = 0;
  const open = new Set();

  const send = (res, status, obj, rawText) => {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json');
    res.end(rawText ?? JSON.stringify(obj));
  };

  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => { raw += d; });
    req.on('end', async () => {
      const path = req.url.split('?')[0];
      if (req.method !== 'POST' || path !== '/search' || req.url !== '/search') {
        // /key, /models, usage, anything: never asked of Perplexity by this project.
        violations.push({ method: req.method, url: req.url });
        return send(res, 404, errorBody('not_found', 'mock: no such route', 404));
      }
      let body = null;
      try { body = JSON.parse(raw); } catch { /* recorded as null */ }
      const n = ++counter;
      const rec = { kind: 'perplexity', url: req.url, headers: { ...req.headers }, body, raw, at: Date.now(), rejected: null, reply: null };
      requests.push(rec);
      const refused = refusalOf(req, body);
      if (refused) {
        rec.rejected = refused;
        rec.reply = { status: refused === 'no_key' ? 401 : 400 };
        return refused === 'no_key' ? send(res, 401, PERPLEXITY_STEPS.auth401().body) : send(res, 400, PERPLEXITY_STEPS.bad400().body);
      }
      const step = (await script(rec, requests.length)) ?? {};
      if (step.delayMs) await new Promise((r) => setTimeout(r, step.delayMs));
      if (step.hang) {
        // Never answered: the caller's deadline or abort ends it. Whether such a request is billed is not known.
        rec.reply = { status: null };
        open.add(res);
        res.on('close', () => open.delete(res));
        return undefined;
      }
      const named = PERPLEXITY_STEP_NAMES.find((k) => step[k]);
      if (step.error || named) {
        const e = step.error ?? PERPLEXITY_STEPS[named]();
        rec.reply = { status: e.status ?? 500 };
        return send(res, e.status ?? 500, e.body ?? errorBody('internal_error', 'mock: scripted error', 500));
      }
      rec.reply = { status: 200 };
      // rawBody: bytes that are not the documented shape (not JSON, or JSON without results).
      if (step.rawBody !== undefined) return send(res, 200, null, String(step.rawBody));
      if (step.body !== undefined) return send(res, 200, step.body);
      return send(res, 200, { id: `${PERPLEXITY_ID_MARKER}-${n}`, results: step.results ?? [] });
    });
  });
  // Idle connections stay open for two minutes, not Node's 5 seconds (keep-alive.mjs says why).
  const kept = holdKeepAlive(server);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    kind: 'perplexity',
    // The adapter appends /search, so the base has no path.
    base: `http://127.0.0.1:${server.address().port}`,
    requests,
    violations,
    /** The server's keep-alive settings, and how many connections were opened (keep-alive.mjs). */
    timeouts: kept.timeouts,
    connections: kept.connections,
    /**
     * `fn(record, nthRequest)` for search requests. A step is one of: `results` (a list, [] for a billed empty answer),
     * `body` (another JSON body with status 200), `rawBody` (bytes with status 200), `hang: true` (never answered),
     * `error: { status, body }`, or one named step from PERPLEXITY_STEPS set to true; `delayMs` waits first.
     */
    setScript(fn) { script = fn; },
    searchRequests: () => requests.filter((r) => r.rejected === null),
    rejected: () => requests.filter((r) => r.rejected !== null),
    async stop() {
      for (const res of open) res.destroy();
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    },
  };
}

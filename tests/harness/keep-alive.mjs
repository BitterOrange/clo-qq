// How long the model and search mocks keep an idle connection open. Node's HTTP server closes one after 5 seconds by
// default and says so in each answer (Keep-Alive: timeout=5). A test process that runs `clo` commands in-process with
// its own fetch keeps a pooled connection to its mock; when about 5 seconds pass between two of its requests, the
// second can go out on a connection the mock has just closed and fail with "fetch failed" (cause ECONNRESET).
// Shown on Linux only, with the process blocked for 6 seconds between two requests (2026-12-24): every process
// failed with the default, none with two minutes. On Windows it is the suspected cause of two failed CI runs of
// tests/e2e-own/qq-model-live.test.mjs, whose 5th test takes 5 to 7 seconds there; their logs say "fetch failed" and
// name no code, and whether the process is blocked or only waiting in that time was not measured.
// Two minutes is longer than any pause a test makes between two requests. The mocks keep keep-alive itself (they do
// not send Connection: close), so the reuse of a connection by the bot and the console stays exercised.
export const MOCK_KEEP_ALIVE_MS = 120000;
// Above the keep-alive time: the server must never give up waiting for the next request's headers before it gives up
// the idle connection.
export const MOCK_HEADERS_TIMEOUT_MS = 125000;

/**
 * Sets both on a mock's HTTP server, before it listens. Returns what the mock hands on to tests:
 * `timeouts()` (the server's settings as they are now) and `connections()` (how many connections were opened).
 */
export function holdKeepAlive(server) {
  server.keepAliveTimeout = MOCK_KEEP_ALIVE_MS;
  server.headersTimeout = MOCK_HEADERS_TIMEOUT_MS;
  let opened = 0;
  server.on('connection', () => { opened += 1; });
  return {
    timeouts: () => ({ keepAliveTimeout: server.keepAliveTimeout, headersTimeout: server.headersTimeout, requestTimeout: server.requestTimeout }),
    connections: () => opened,
  };
}

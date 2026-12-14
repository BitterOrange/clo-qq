// The terminal of a console run: whether one is there, and a line read from it. No other module of the console here,
// so common.mjs (makeContext) can use it.
//
// Input is read synchronously from fd 0. An asynchronous read would leave a pending read on the terminal after the
// answer, and the editor clo setup opens next would lose its first keystroke to it. The cost: no timeout. Ctrl-C ends
// the command (only finished atomic writes stay), Ctrl-D counts as no answer.
import { readSync } from 'node:fs';
import { isatty } from 'node:tty';

const MAX_LINE_BYTES = 4096;

const pause = (ms) => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

// One line from fd, without its line end; null at end of input. A terminal in its normal (cooked) mode hands the line
// over only after Enter, so this blocks until then.
export function readLineSync(fd = 0) {
  const buf = Buffer.alloc(1);
  const bytes = [];
  for (;;) {
    let n;
    try {
      n = readSync(fd, buf, 0, 1, null);
    } catch (e) {
      if (e.code === 'EAGAIN') {
        pause(50);
        continue;
      }
      if (e.code === 'EOF') return bytes.length ? Buffer.from(bytes).toString('utf8') : null;
      throw e;
    }
    if (n === 0) return bytes.length ? Buffer.from(bytes).toString('utf8') : null;
    if (buf[0] === 0x0a) return Buffer.from(bytes).toString('utf8').replace(/\r$/, '');
    if (bytes.length < MAX_LINE_BYTES) bytes.push(buf[0]);
  }
}

// What makeContext gives a console started from a real terminal. stdout: the stream the console writes to; anything
// but the process's own (a test's buffer, start.ps1's output file) is no terminal.
export function terminalOf(stdout) {
  const interactive = stdout === process.stdout && isatty(0) && isatty(1);
  return { interactive, readLine: interactive ? () => readLineSync(0) : () => null };
}

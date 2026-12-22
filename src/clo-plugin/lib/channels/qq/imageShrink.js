// Makes a photo smaller when it is too large for the model provider, instead of refusing it: a phone's original can be
// over 8000 px a side. The work is a second or so of pure JavaScript (jpegCodec.js), so it runs in a worker thread and
// the bot's event loop goes on. One picture at a time in the whole process. The picture stays in memory only.
import { Worker } from 'node:worker_threads';

export { canShrink } from './jpegCodec.js';
// The most bytes read of a photo that will be shrunk.
export const SHRINK_MAX_BYTES = 20000000;
const WORKER = new URL('./imageShrinkWorker.js', import.meta.url);
// The worker's own heap. The picture is outside it, in arrays whose size jpegCodec.js bounds: about 10 MB a component.
const LIMITS = { maxOldGenerationSizeMb: 64, maxYoungGenerationSizeMb: 16, codeRangeSizeMb: 16, stackSizeMb: 2 };

let last = Promise.resolve();

/**
 * The photo as a smaller JPEG of at most maxBytes, or null when it cannot be done: a kind that is not read, a broken
 * file, a worker that failed, or signal aborted, while waiting for another picture too. Never throws. bytes is handed
 * over: the caller must not use it afterwards.
 */
export function shrinkImage(bytes, { maxBytes, signal, worker = WORKER }) {
  const turn = last.then(() => (signal.aborted ? null : runWorker(worker, bytes, { maxBytes, signal })));
  // Without the result, which would otherwise stay in memory until the next picture.
  last = turn.then(() => {});
  if (signal.aborted) return Promise.resolve(null);
  return new Promise((resolve) => {
    const stop = () => resolve(null);
    signal.addEventListener('abort', stop, { once: true });
    turn.then((out) => {
      signal.removeEventListener('abort', stop);
      resolve(out);
    });
  });
}

// Resolves once the thread is gone, so the next picture never starts beside it.
function runWorker(url, bytes, { maxBytes, signal }) {
  return new Promise((resolve) => {
    let out = null;
    let w;
    try {
      // A small Buffer shares its memory with others and cannot be handed over by itself.
      const whole = bytes.byteLength === bytes.buffer.byteLength ? new Uint8Array(bytes.buffer) : Uint8Array.from(bytes);
      // No environment, no launch options and no output of its own: it needs none of them.
      w = new Worker(url, {
        workerData: { bytes: whole, maxBytes }, transferList: [whole.buffer], env: {}, argv: [], execArgv: [], stdout: true, stderr: true, resourceLimits: LIMITS,
      });
    } catch {
      resolve(null);
      return;
    }
    const stop = () => w.terminate();
    signal.addEventListener('abort', stop, { once: true });
    w.on('message', (m) => {
      if (m instanceof Uint8Array && m.length <= maxBytes && !signal.aborted) out = Buffer.from(m.buffer, m.byteOffset, m.byteLength);
    });
    w.on('error', () => {});
    w.on('exit', () => {
      signal.removeEventListener('abort', stop);
      resolve(out);
    });
    // Stopping the bot does not wait for a picture.
    w.unref();
  });
}

// The worker of imageShrink.js: one picture in, one smaller JPEG or null out, then it ends. It reads nothing else, and
// no message of an error leaves it: what went wrong is not worth more than "not this one".
import { parentPort, workerData } from 'node:worker_threads';
import { shrink } from './jpegCodec.js';

let out = null;
try {
  out = shrink(workerData.bytes, { maxBytes: workerData.maxBytes });
} catch {
  // A file this reader does not take, or a broken one.
}
parentPort.postMessage(out, out ? [out.buffer] : []);

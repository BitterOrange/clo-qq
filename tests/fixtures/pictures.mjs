// Pictures for the tests: only their first bytes matter, padded to a length. No real picture is stored.
const pad = (head, size) => Buffer.concat([head, Buffer.alloc(Math.max(0, size - head.length), 0x20)]);

export function png(width = 4, height = 3, size = 64) {
  const b = Buffer.alloc(33);
  Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(b);
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  return pad(b, size);
}
export function gif(width = 4, height = 3) {
  const b = Buffer.alloc(13);
  b.write('GIF89a', 'latin1');
  b.writeUInt16LE(width, 6);
  b.writeUInt16LE(height, 8);
  return pad(b, 40);
}
// An EXIF-like segment before the frame header, as a phone writes it.
export function jpeg(width = 4, height = 3) {
  const app = Buffer.concat([Buffer.from([0xff, 0xe1, 0, 10]), Buffer.alloc(8)]);
  const sof = Buffer.from([0xff, 0xc2, 0, 17, 8, height >> 8, height & 255, width >> 8, width & 255, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app, sof, Buffer.from([0xff, 0xd9])]);
}
export function webpX(width = 4, height = 3) {
  const b = Buffer.alloc(30);
  b.write('RIFF', 0, 'latin1');
  b.write('WEBPVP8X', 8, 'latin1');
  b.writeUIntLE(width - 1, 24, 3);
  b.writeUIntLE(height - 1, 27, 3);
  return b;
}
export function webpL(width = 4, height = 3) {
  const b = Buffer.alloc(26);
  b.write('RIFF', 0, 'latin1');
  b.write('WEBPVP8L', 8, 'latin1');
  b[20] = 0x2f;
  b.writeUInt32LE(((height - 1) << 14) | (width - 1), 21);
  return b;
}
export function webpLossy(width = 4, height = 3) {
  const b = Buffer.alloc(30);
  b.write('RIFF', 0, 'latin1');
  b.write('WEBPVP8 ', 8, 'latin1');
  b.set([0x9d, 0x01, 0x2a], 23);
  b.writeUInt16LE(width, 26);
  b.writeUInt16LE(height, 28);
  return b;
}

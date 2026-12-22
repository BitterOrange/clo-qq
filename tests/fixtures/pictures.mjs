// Pictures for the tests. Most are only first bytes, padded to a length; the JPEGs at the end are whole ones, all made
// here or by a drawing library. No real picture is stored.
import { encodeJpeg } from '../../src/clo-plugin/lib/channels/qq/jpegCodec.js';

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
// An EXIF-like segment before the frame header, as a phone writes it. The header says progressive unless told otherwise.
export function jpeg(width = 4, height = 3, { sof: kind = 0xc2 } = {}) {
  const app = Buffer.concat([Buffer.from([0xff, 0xe1, 0, 10]), Buffer.alloc(8)]);
  const sof = Buffer.from([0xff, kind, 0, 17, 8, height >> 8, height & 255, width >> 8, width & 255, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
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

// ---- whole JPEGs ----

// Four flat quarters: red, green / blue, yellow (R, G, B).
export const QUARTERS = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0]];
export const yccOf = ([r, g, b]) => [0.299 * r + 0.587 * g + 0.114 * b, 128 - 0.168736 * r - 0.331264 * g + 0.5 * b, 128 + 0.5 * r - 0.418688 * g - 0.081312 * b];

// The quarters at 72 x 56, written by Pillow 13.0.0 (libjpeg-turbo) at quality 90, so that the reader is held against
// files it had no part in. restarts has a marker every second block group; the last three are kinds that are not read.
const PILLOW = {
  c444: '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAA4AEgDAREAAhEBAxEB/8QAGAABAQEBAQAAAAAAAAAAAAAAAAkHCAr/xAAtEAEAAAEHDAIDAAAAAAAAAAAApAgRExcYZWYJFBVFR2GEhcPE4uMCBRYjQv/EABkBAQADAQEAAAAAAAAAAAAAAAAGBwkKCP/EADURAQAAAAcNBgcAAAAAAAAAAAAGCBEYZaPjEhMUFhdDRmOChKLE4gIhQWLBwgQHFSRCYXP/2gAMAwEAAhEDEQA/AOdFGNUwAAGxyedf8P1EJhLmdr0Zjx1NHt65dsaEMxwAAHHK7XTgAAA2OTzr/h+ohMJcztejMeOpo9vXLtjQhmOAAA45Xa6cAAAGxyedf8P1EJhLmdr0Zjx1NHt65dsaEMxwAAE+61briPFqhNlpiotm1U4aiq6yK1briPEmy0xUWxOGoqusitW64jxJstMVFsThqKrrIrVuuI8SbLTFRbE4aiq6ydaSCfpa5fzr92h9G5j/ADT0lJnG/wCM01Hvnn3PHUYaA2Sf6V9zhOE378L3c3u9ebtyy3f6kk8Ze7z/APNf4nLjgPdgeB3zW3d9uP5XNzevNLdeEnf1rZ1xBBex45xo1PF0vP8AkLpKqtSzriCC9hjRqeLpMhdJVVqWdcQQXsMaNTxdJkLpKqtSzriCC9hjRqeLpMhdJVVqiu6bk7AAAUHyTW1TlXeMq48+je98snEGc9s+5QZlWnAAADz5OqhR4AACg+Sa2qcq7xlXHn0b3vlk4gzntn3KDMq04AAAefJ1UKPAAAUHyTW1TlXeMq48+je98snEGc9s+5QZlWnAAAD/2Q==',
  c422: '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAA4AEgDASEAAhEBAxEB/8QAGAABAQEBAQAAAAAAAAAAAAAAAAkHCAr/xAAtEAEAAAEHDAIDAAAAAAAAAAAApAgRExcYZWYJFBVFR2GEhcPE4uMCBRYjQv/EABoBAQADAQEBAAAAAAAAAAAAAAAHCAkFCgb/xAA1EQABAAMKDAcBAAAAAAAAAAAAAwURAQYIEjdlgaOytAQTFBYXGDI0NYOE4wIHISJjouIj/9oADAMBAAIRAxEAPwDnQQYapgAbHJ51/wAP1GxotXW/pKLLhhXCWlWW/IuyEDiFYwAOORNp6cAANjk86/4fqNjRaut/SUWXDCuEtKst+RdkIHEKxgAccibT04AAbHJ51/w/UbGi1db+kosuGFcJaVZb8i7IQOIVjAAn3WrdcR4lat1xHi1Q1ZZ4qO8bVaw01V3aFat1xHiVq3XEeJqyzxUd4aw01V3aOtJBP0tcv51+7Q+jcx/mnpKTON/xmmo988+51rZ1xBBexmv5v4NmC/fD3ttx+Ixfv2I0dCjSbPuYyMzadaxvo1hT9/zytKD48KfdlGTZTE/nExkXFo/Ci243ga2JG2XGNZ6sa6s64ggvYWdcQQXsQ5nR8P2/JH+gucqruizriCC9gZ0fD9vyNBc5VXdIrj03H3YAFB8k1tU5V3igzAGFHK8uunuqAlRScPR02nQKqncAA8+Q9VBB4AFB8k1tU5V3igzAGFHK8uunuqAlRScPR02nQKqncAA8+Q9VBB4AFB8k1tU5V3igzAGFHK8uunuqAlRScPR02nQKqncAA//Z',
  c420: '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAA4AEgDASIAAhEBAxEB/8QAGQABAQEBAQEAAAAAAAAAAAAAAAcJCAYK/8QALRABAAABBwwCAwAAAAAAAAAAAKQIERMXGGVmCRQVRUdhhIXDxOLjAgUWI0L/xAAaAQEAAwEBAQAAAAAAAAAAAAAABwgJBQoG/8QANREAAQEEBAoJBQAAAAAAAAAAAAIBAwUGERIXowQIEyE3VIGytNMHFTVTVYSh0dIiMTI0g//aAAwDAQACEQMRAD8A50AQYapgABY5POv+H6ixo5J51/w/UWNFsa/febN1hhXjLaVov/DhnIAcQrGAAHHI8DWrdcR4lat1xHiu/YlP/h1645h6DbX5I1+7fcs98PA1q3XEeJWrdcR4liU/+HXrjmC1+SNfu33LOoZPOv8Ah+osaXyCfpa5fzr92h9G5j/NPSUmcb/jNNR7559zrWzriCC9ioU+uXkpzHhMGjLMlhDqpWT+VFZ2lbM6KyW0pUxuZrfvQ3PSwy16apZi08z7EZhl5zlsEfZKouslFNRy7Qr6VqSplCkqZnSymillLGsaRoWWzriCC9hZ1xBBex8B15D+89FexCNls36leOvmRoWWzriCC9gdeQ/vPRXsLLZv1K8dfMxXAelAsgAAGg+Sa2qcq7xoMz5yTW1TlXeNBmAONHpejXl+FcEqQTs93t3mgBVU7gAAfPkA9VBB4AAaD5JrapyrvGgwMAcaPS9GvL8K4JUgnZ7vbvNACqp3AAA//9k=',
  c411: '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAA4AEgDASIAAhEBAxEB/8QAGQABAQEBAQEAAAAAAAAAAAAAAAcJCAYK/8QALRABAAABBwwCAwAAAAAAAAAAAKQIERMXGGVmCRQVRUdhhIXDxOLjAgUWI0L/xAAaAQEAAwEBAQAAAAAAAAAAAAAABwgJBQoG/8QANREAAQEEBAoJBQAAAAAAAAAAAAIBAwUGERIXowQIEyE3VIGytNMHFTVTVYSh0dIiMTI0g//aAAwDAQACEQMRAD8A50AQYapgABY5POv+H6ixo5J51/w/UWNFsa/febN1hhXjLaVov/DhnIAcQrGAAHHI8DWrdcR4lat1xHiu/YlP/h1645h6DbX5I1+7fcs98PA1q3XEeJWrdcR4liU/+HXrjmC1+SNfu33LOoZPOv8Ah+osaXyCfpa5fzr92h9G5j/NPSUmcb/jNNR7559zrWzriCC9ioU+uXkpzHhMGjLMlhDqpWT+VFZ2lbM6KyW0pUxuZrfvQ3PSwy16apZi08z7EZhl5zlsEfZKouslFNRy7Qr6VqSplCkqZnSymillLGsaRoWWzriCC9hZ1xBBex8B15D+89FexCNls36leOvmRoWWzriCC9gdeQ/vPRXsLLZv1K8dfMxXAelAsgAAGg+Sa2qcq7xoMz5yTW1TlXeNBmAONHpejXl+FcEqQTs93t3mgBVU7gAAfPkA9VBB4AAaD5JrapyrvGgwMAcaPS9GvL8K4JUgnZ7vbvNACqp3AAA//9k=',
  grey: '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/wAALCAA4AEgBAREA/8QAGAABAQEBAQAAAAAAAAAAAAAAAAkHCAr/xAAtEAEAAAEHDAIDAAAAAAAAAAAApAgRExcYZWYJFBVFR2GEhcPE4uMCBRYjQv/aAAgBAQAAPwDnQBscnnX/AA/UbGA45AbHJ51/w/UbGA45AbHJ51/w/UbGAn3WrdcR4lat1xHiVq3XEeJWrdcR4utJBP0tcv51+7Q+jcx/mnpKTON/xmmo988+51rZ1xBBews64ggvYWdcQQXsLOuIIL2IrgKD5JrapyrvFBgHnyAUHyTW1TlXeKDAPPkAoPkmtqnKu8UGAf/Z',
  restarts: '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAA4AEgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/90ABAAC/9oADAMBAAIRAxEAPwD50ooor8MP9UwooooA/9Dl/wBnn/mP/wDbv/7Ur2OvHP2ef+Y//wBu/wD7Ur2Ov46zr/f6ny/9JR/P30lv+TrZv/3A/wDUaiFFFFeIfzGf/9Hu6KKK/h8/ziPjmiuB/wCFq/8AUL/8mP8A7Gj/AIWr/wBQv/yY/wDsa/t//iCXH/8A0Lv/ACrQ/wDlh/0G/wDEX+CP+g//AMp1v/lZ/9L50orgf+Fq/wDUL/8AJj/7Gj/hav8A1C//ACY/+xpf8QS4/wD+hd/5Vof/ACw/vD/iL/BH/Qf/AOU63/ys+of2ef8AmP8A/bv/AO1K9jry/wDYJ0X/AIXL/wAJ1++/sf8As37D/D5/meZ9o91xjy/fOfavrX/hnX/qYP8AyS/+2V/IXHtGpwnxHicmzleyxFLk5o/FbmpxmtYc0XeMk9G97PW6P8tfGrhnNuOePcx4h4eo+2wlb2XJPmjC/JRpwl7s5RkrSjJaxV7XV00z/9Pu6K9l/wCGdf8AqYP/ACS/+2Uf8M6/9TB/5Jf/AGyv4C/tzL/+fn4S/wAj+N/+IW8X/wDQF/5Upf8AyZ41RXsv/DOv/Uwf+SX/ANsoo/tzL/8An5+Ev8g/4hbxf/0Bf+VKX/yZ/9T896KKK/1TPhwooooA/9VP+CTX/NVP+4V/7eV+g1fnz/wSa/5qp/3Cv/byv0Gr+VPpR/8AJ3s6/wC5f/1FoHuZJ/yL6fz/APSmFFFFfyqe4f/W/QWiiiv8qj7g/nyooor/AKqD8PP/1/z3ooor/VM+HP0H/wCCTX/NVP8AuFf+3lfoNRRX+AP0o/8Ak72df9y//qLQP1TJP+RfT+f/AKUz/9D9BaKKK/yqPuAooooA/9k=',
  progressive: '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wgARCAA4AEgDASIAAhEBAxEB/8QAGQABAQEBAQEAAAAAAAAAAAAAAAYIBwUJ/8QAGQEBAAMBAQAAAAAAAAAAAAAAAAYHCAQJ/9oADAMBAAIQAxAAAAHnIguqQLKxjrGLYVDirEDjjwF3+g/vvAHUbGX63UOWoxZo/CIxZjFY9KLIA0HoPPmg8ASoKq7gPnyPVSDgaD0GYAlQVV3Af//EABsQAAEFAQEAAAAAAAAAAAAAAAAGFRYgMAcD/9oACAEBAAEFAqJ7FPYp6rqOo6jqILxeSOkdI6R2vJseTY8mr//EACwRAAADBAcIAwAAAAAAAAAAAAECBQAEEBYREjE0QVOiAwYHICHR0vA2grP/2gAIAQMBAT8BhxL+Vvf0/MkZvRM/Sfxab0TP0n8W31THtcXnhQTyV9kerQNIBYQoD0EQG0BwaVlfJ1F7tKyvk6i94uV3L7jyuV3L7jH/xAAsEQAAAgQNBQEAAAAAAAAAAAACBAABBRADBxEUFjE2QVJUg6KxICIzs9Lw/9oACAECAQE/AXHfOL9c+hLfy+4H0lCW/l9wPpG8ATJaMITOdsIGSVVdYVLulVUtJ8XxcpPi+Ll8aNrzun6gdMaNrzun6gP/AP/EACcQAAACBwgDAAAAAAAAAAAAAACiAwUgMDM04QQREhOCg8HCIWHR/9oACAEBAAY/AmE+nlyn08uU+nlmEYQjCEYQjC3ecnLwe778XwTBKiYJUTBKiYJVla7Xdytdru5Wu13Z/8QAGRAAAwEBAQAAAAAAAAAAAAAAAPDxsUBQ/9oACAEBAAE/IevMxIEgSBIM28jwEREAAf/aAAwDAQACAAMAAAAQ/wD1/ffvmMsggvvvggvvvv/EABsRAAICAwEAAAAAAAAAAAAAAAERILEQITFR/9oACAEDAQE/EJnccej5c8khAbBphggxbbuWjctn/8QAHxEAAQMDBQAAAAAAAAAAAAAAAQARIbHR8BAgMDFx/9oACAECAQE/ENKKjb98I/ywwy8cBgntjLhYBYsAs44Yf//EABoQAQABBQAAAAAAAAAAAAAAABFAUFFhcfD/2gAIAQEAAT8QnoiRERxAi4NlxQCIiqq//9k=',
  cmyk: '/9j/7gAOQWRvYmUAZAAAAAAA/9sAQwADAgIDAgIDAwMDBAMDBAUIBQUEBAUKBwcGCAwKDAwLCgsLDQ4SEA0OEQ4LCxAWEBETFBUVFQwPFxgWFBgSFBUU/8AAFAgAOABIBEMRAE0RAFkRAEsRAP/EABcAAQEBAQAAAAAAAAAAAAAAAAAJCgj/xAAxEAEAAAQEAgUNAQAAAAAAAAAACUeFxBlnpuQSFAgRExUWAxcYISImOUFCRWFiY5T/2gAOBEMATQBZAEsAAD8AqmlUlUqmAAAAlXHOknW7BVSBjOyiX4JVqqAAAAA1UMq4AAAAJVxzpJ1uwVUgYzsol+CVaqgAAAANVDKuAAAACVcc6SdbsFVIGM7KJfglWqoAAAACqmOdknqvZMq6qmBjnZpTehjnZJ6r2QYGOdmlN6GOdknqvZBgY52aU3oY52Seq9kGBjnZpTeh8aPJ3za1zvHvD/N2XZ8h+/F2v08PtVUgYzsol+5V6c/QY9C7wT77eMfEvPfaeR5bl+X/AL+V4+LmPx1cPz6/UMDHOzSm9VUcqhgY52aU3oBgY52aU3oBgY52aU3oCVbKu1UAAAACqkDGdlEv1VIGM7KJfpVxzpJ1uwFVFVEqwAAABlXZV2qgAAAAVUgYzsol+qpAxnZRL9KuOdJOt2AqoqolWAAAAMq7Ku1UAAAACqkDGdlEv1VIGM7KJfpVxzpJ1uwFVFVEqwAAAB//2Q==',
  rgb: '/9j/7gAOQWRvYmUAZAAAAAAA/9sAQwADAgIDAgIDAwMDBAMDBAUIBQUEBAUKBwcGCAwKDAwLCgsLDQ4SEA0OEQ4LCxAWEBETFBUVFQwPFxgWFBgSFBUU/8AAEQgAOABIA1IRAEcRAEIRAP/EABcAAQEBAQAAAAAAAAAAAAAAAAAJCgj/xAAxEAEAAAQEAgUNAQAAAAAAAAAACUeFxBlnpuQSFAgRExUWAxcYISImOUFCRWFiY5T/2gAMA1IARwBCAAA/AKppVJVAAAJVxzpJ1uwVUgYzsol+JVqqAAADVQyrgAACVcc6SdbsFVIGM7KJfiVaqgAAA1UMq4AAAlXHOknW7BVSBjOyiX4lWqoAAAKqY52Seq9kyrqqYGOdmlN6Y52Seq9kGBjnZpTemOdknqvZBgY52aU3pjnZJ6r2QYGOdmlN6fGjyd82tc7x7w/zdl2fIfvxdr9PD7VVIGM7KJfuVenP0GPQu8E++3jHxLz32nkeW5fl/wC/lePi5j8dXD8+v1MDHOzSm9VUcqmBjnZpTegYGOdmlN6BgY52aU3oJVsq7VQAAAqpAxnZRL9VSBjOyiX6Vcc6SdbsFVFVEqwAAGVdlXaqAAAFVIGM7KJfqqQMZ2US/SrjnSTrdgqoqolWAAAyrsq7VQAAAqpAxnZRL9VSBjOyiX6Vcc6SdbsFVFVEqwAAH//Z',
};
export const PILLOW_READ = ['c444', 'c422', 'c420', 'c411', 'grey', 'restarts'];
export const PILLOW_REFUSED = ['progressive', 'cmyk', 'rgb'];
export const pillow = (name) => Buffer.from(PILLOW[name], 'base64');

/** The quarters as planes for encodeJpeg. */
export function quarters(width, height) {
  const planes = [0, 1, 2].map((k) => {
    const [w, h] = k === 0 ? [width, height] : [Math.ceil(width / 2), Math.ceil(height / 2)];
    const p = new Uint8Array(w * h);
    for (let y = 0; y < h; y += 1) {
      for (let half = 0; half < 2; half += 1) p.fill(yccOf(QUARTERS[(y < h / 2 ? 0 : 2) + half])[k], y * w + (half * w) / 2, y * w + ((half + 1) * w) / 2);
    }
    return p;
  });
  return { width, height, planes };
}
/** A real JPEG of the quarters, as large as a phone's photo when asked. */
export const photo = (width, height) => Buffer.from(encodeJpeg(quarters(width, height), { maxBytes: 20000000 }));

/** The same file with an Exif segment that says how the camera was held (1 to 8). */
export function withOrientation(file, orientation, { little = true } = {}) {
  const t = Buffer.alloc(26);
  const u16 = (v, at) => (little ? t.writeUInt16LE(v, at) : t.writeUInt16BE(v, at));
  const u32 = (v, at) => (little ? t.writeUInt32LE(v, at) : t.writeUInt32BE(v, at));
  t.write(little ? 'II' : 'MM', 0, 'latin1');
  u16(42, 2);
  u32(8, 4);
  u16(1, 8);
  u16(0x0112, 10);
  u16(3, 12);
  u32(1, 14);
  u16(orientation, 18);
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), t]);
  return Buffer.concat([file.subarray(0, 2), Buffer.from([0xff, 0xe1, 0, body.length + 2]), body, file.subarray(2)]);
}

// Reading pictures (user's decision, 2026-12-22): which group has it on, which turns, and what the model is told.
// The pictures themselves are read by channels/qq/imageFetch.js and live only in the turn. Pure, but for the notes file.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

// The turns that may read pictures: a real @, a reply to her, a name judged to be addressed to her.
export const IMAGE_CLASSES = new Set(['at', 'reply_bot', 'name_addressed']);
// The most tokens one picture takes on every model this build knows (the providers' published figure, not measured).
export const IMAGE_TOKENS = 4784;
// Turns with pictures per person per clock hour when limits.picturesPerPersonPerHour is not written (user's decision,
// 2026-12-22); past it the message is answered with the pictures unread.
export const PICTURES_PER_PERSON_DEFAULT = 10;

// The hosts pictures are read from: exact names, from Tencent's own source. No real event has shown them yet, so the
// owner can add to them (images.hosts), and only names under QQ's own suffixes.
export const IMAGE_HOSTS = Object.freeze(['multimedia.nt.qq.com.cn', 'multimedia.nt.qq.com']);
export const IMAGE_HOST_SUFFIXES = Object.freeze(['.qq.com', '.qq.com.cn', '.qpic.cn']);
const HOST_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;
export const isQqMediaHost = (h) => typeof h === 'string' && HOST_RE.test(h) && IMAGE_HOST_SUFFIXES.some((s) => h.endsWith(s));

/** Whether a group's picture switch is on in the effective file. */
export function groupImagesOn(eff, groupId) {
  const groups = eff?.qq?.groups;
  return Boolean(groups && Object.hasOwn(groups, groupId)) && groups[groupId]?.images === true;
}

// The notes of a turn whose message has pictures, as part of the second system block (turn.js), beside the decision
// prompt in the persona folder. Not one of the shared persona files, so every other turn's system prompt is unchanged.
export const IMAGE_NOTE_FILE = 'image-notes.zh.md';
export function readImageNote(eff) {
  const text = readFileSync(join(dirname(eff.paths.decisionPromptFile), IMAGE_NOTE_FILE), 'utf8').trim();
  if (!text) throw new Error('image notes are empty');
  return text;
}

// The same group, a message with no picture: she must not say she cannot see pictures at all.
export const IMAGE_NOTE_NONE = '图片（只在这一轮有效）：这个群打开了看图，但这条消息里没有收到能看的图片。对方问起某张图片时，直说这次没看到；对方可能已经引用了，只是图片没有传过来，所以不要说对方没引用，请对方把图片和话发在同一条消息里再 @ 你。不要说你看不了图片。你自己在 `recent` 里刚说过看到了什么的，可以按那时说的接着答，但不要补充新的细节。`recent` 里的 `[图片]` 你仍然看不到，不要猜内容。';

/** A turn's pictures as the message JSON has them: where each came from and its status, never an address or bytes. */
export const imageListOf = (images) => images.map((i) => ({ from: i.from, ...(i.by ? { by: i.by } : {}), status: i.status }));
/** The pictures that go with the request, in order. */
export const sentImagesOf = (images) => (Array.isArray(images) ? images : []).filter((i) => i.status === 'ok');

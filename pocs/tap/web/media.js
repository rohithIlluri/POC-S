// Voice clips and profile photos: what is allowed, and how to check what
// another phone sends. Anything from another phone is untrusted, so every
// received clip and photo goes through these checks before it is stored or shown.

// A voice message is sent as one sealed envelope. The server accepts 96 KB, and
// base64 grows data by a third twice (once for the audio, once when sealed),
// so a clip's audio stays under 40 KB.
export const VOICE_MAX_SECONDS = 30;
export const VOICE_MAX_BYTES = 40 * 1000;
export const VOICE_BITS_PER_SECOND = 12000;
export const VOICE_MIMES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];

// A profile photo is a small JPEG, made on the phone (which also strips where
// and when it was taken). It is sent only to people you have connected with.
export const PHOTO_PIXELS = 96;
export const PHOTO_MAX_CHARS = 12000;

const B64URL = /^[A-Za-z0-9_-]+$/; // how phones encode audio (crypto.js b64: URL-safe, no padding)
const JPEG_URL = /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/;

export function pickMime(isSupported) {
  return VOICE_MIMES.find((m) => isSupported(m)) || '';
}

export function formatDuration(seconds) {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

// Browsers write the same type in different ways ("audio/ogg; codecs=opus"), so
// it is brought to one of ours before it is sent or checked. '' means unusable.
export function normalMime(mime) {
  const m = String(mime || '').toLowerCase().replace(/\s/g, '');
  return VOICE_MIMES.find((x) => x === m) || VOICE_MIMES.find((x) => x.split(';')[0] === m.split(';')[0]) || '';
}

export const isPhoto = (s) => typeof s === 'string' && s.length <= PHOTO_MAX_CHARS && JPEG_URL.test(s);

// checkVoice returns { dur, mime, audio } for a clip we're willing to keep, or null.
export function checkVoice(msg) {
  if (!msg || typeof msg.audio !== 'string' || typeof msg.mime !== 'string') return null;
  const mime = normalMime(msg.mime);
  if (!mime) return null;
  const dur = Number(msg.dur);
  if (!Number.isFinite(dur) || dur <= 0 || dur > VOICE_MAX_SECONDS + 2) return null;
  const maxChars = Math.ceil((VOICE_MAX_BYTES * 1.5 * 4) / 3); // a little room beyond our own limit
  if (msg.audio.length === 0 || msg.audio.length > maxChars || !B64URL.test(msg.audio)) return null;
  return { dur: Math.round(dur * 10) / 10, mime, audio: msg.audio };
}

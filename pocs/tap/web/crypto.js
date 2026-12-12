// This phone's keys, and the two things it does with them.
//
//  - It signs every request, so the server knows which phone is asking
//    without accounts, passwords or sessions. The server keeps nothing.
//  - It seals every message end to end: ECDH P-256, then HKDF-SHA256, then
//    AES-GCM. The server passes along bytes it cannot read.
//
// Private keys are created non-extractable: the browser can use them, but
// nothing, this page included, can read them out.
const subtle = globalThis.crypto.subtle;
const enc = new TextEncoder();
const dec = new TextDecoder();
const SIGN = { name: 'ECDSA', namedCurve: 'P-256' };
const SIG_HASH = { name: 'ECDSA', hash: 'SHA-256' };
const BOX = { name: 'ECDH', namedCurve: 'P-256' };

export const b64 = {
  encode(bytes) {
    let s = '';
    for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  },
  decode(str) {
    const s = atob(str.replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(s, (c) => c.charCodeAt(0));
  },
};

const sha256 = async (bytes) => new Uint8Array(await subtle.digest('SHA-256', bytes));

// A device id is the fingerprint of a signing key: anyone can check it.
export async function deviceId(signKeyB64) {
  return b64.encode(await sha256(b64.decode(signKeyB64))).slice(0, 22);
}

export async function newIdentity() {
  const sign = await subtle.generateKey(SIGN, false, ['sign', 'verify']);
  const box = await subtle.generateKey(BOX, false, ['deriveBits']);
  const signPub = b64.encode(await subtle.exportKey('raw', sign.publicKey));
  const boxPub = b64.encode(await subtle.exportKey('raw', box.publicKey));
  const id = { sign: sign.privateKey, box: box.privateKey, signPub, boxPub };
  id.bind = await signText(id, boxPub); // proves the box key is this phone's
  id.device = await deviceId(signPub);
  return id;
}

export async function signText(id, text) {
  return b64.encode(await subtle.sign(SIG_HASH, id.sign, enc.encode(text)));
}

export async function verifyText(signKeyB64, text, sigB64) {
  try {
    const key = await subtle.importKey('raw', b64.decode(signKeyB64), SIGN, false, ['verify']);
    return await subtle.verify(SIG_HASH, key, b64.decode(sigB64), enc.encode(text));
  } catch {
    return false;
  }
}

// The three headers that prove a request came from this phone, just now.
export async function signRequest(id, method, path, body, nowMs) {
  const time = String(nowMs);
  const sum = b64.encode(await sha256(enc.encode(body || '')));
  return {
    'X-Tap-Key': id.signPub,
    'X-Tap-Time': time,
    'X-Tap-Sig': await signText(id, `${method}\n${path}\n${time}\n${sum}`),
  };
}

// ---- sealing ----

const shared = new Map(); // their box key -> AES key, for this page's lifetime

async function sharedKey(id, theirBoxB64) {
  if (!shared.has(theirBoxB64)) {
    shared.set(theirBoxB64, (async () => {
      const pub = await subtle.importKey('raw', b64.decode(theirBoxB64), BOX, false, []);
      const bits = await subtle.deriveBits({ name: 'ECDH', public: pub }, id.box, 256);
      const hkdf = await subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey']);
      return subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: enc.encode('tap-box-v1') },
        hkdf, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    })());
  }
  return shared.get(theirBoxB64);
}

// seal encrypts msg for one phone. The sender and recipient are bound into
// the ciphertext, so the server can't redirect or replay it to someone else.
export async function seal(id, to, theirBoxB64, msg) {
  const key = await sharedKey(id, theirBoxB64);
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(`${id.device}>${to}`) },
    key, enc.encode(JSON.stringify(msg)));
  return JSON.stringify({ v: 1, box: id.boxPub, bind: id.bind, iv: b64.encode(iv), ct: b64.encode(ct) });
}

// open checks who a sealed message is from and decrypts it. from and fromKey
// are what the server says; the signature on the box key, and the device id
// being the hash of the signing key, mean it can't lie about either.
// Returns { msg, box } or null.
export async function open(id, from, fromKey, payload) {
  try {
    const env = JSON.parse(payload);
    if (env.v !== 1 || (await deviceId(fromKey)) !== from) return null;
    if (!(await verifyText(fromKey, env.box, env.bind))) return null;
    const key = await sharedKey(id, env.box);
    const pt = await subtle.decrypt({ name: 'AES-GCM', iv: b64.decode(env.iv), additionalData: enc.encode(`${from}>${id.device}`) },
      key, b64.decode(env.ct));
    return { msg: JSON.parse(dec.decode(pt)), box: env.box };
  } catch {
    return null;
  }
}

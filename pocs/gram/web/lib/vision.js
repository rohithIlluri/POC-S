// Photo → food, entirely on this device.
//
// Two engines, both local:
//  1. Chrome's built-in Gemini Nano (Prompt API with image input), when the
//     browser already has it ready. It can list several foods with gram guesses.
//  2. Gram's own recogniser: a CLIP image encoder (ONNX, ~96 MB) downloaded
//     once from this site into this browser's storage, run in a Web Worker with
//     WebAssembly. It picks the closest of ~150 dishes and foods.
//
// The photo is decoded in memory, shrunk to 224×224 and dropped. It is never
// written to storage and never sent anywhere — the CSP blocks any such request.
import { rank, nanoLines, NANO_PROMPT, NANO_SCHEMA } from './vision-core.js';

const BASE = new URL('../model/', import.meta.url);
const CACHE = 'gram-model-v1';
let metaP = null, textP = null, worker = null, readyP = null, seq = 0;
const pending = new Map();

export function meta() {
  metaP ||= fetch(new URL('classes.json', BASE)).then((r) => { if (!r.ok) throw new Error('model index missing'); return r.json(); });
  return metaP;
}
function textMatrix() {
  textP ||= fetch(new URL('text.bin', BASE)).then((r) => r.arrayBuffer()).then((b) => new Float32Array(b));
  return textP;
}
const partUrl = (p) => new URL(p, BASE).href;

/** 'ready' (downloaded), 'none', or 'unsupported'. */
export async function modelStatus() {
  if (!('caches' in self) || !('Worker' in self) || typeof WebAssembly !== 'object' || !('createImageBitmap' in self)) return 'unsupported';
  try {
    if (!(await caches.has(CACHE))) return 'none'; // don't create an empty cache just by looking
    const m = await meta();
    const c = await caches.open(CACHE);
    for (const p of m.parts) if (!(await c.match(partUrl(p)))) return 'none';
    return 'ready';
  } catch { return 'none'; }
}

export async function modelSize() { return (await meta()).bytes; }

/** Download the model once into this browser's storage. onProgress(fraction). */
export async function downloadModel(onProgress = () => {}) {
  const m = await meta();
  const c = await caches.open(CACHE);
  let done = 0;
  const chunks = [];
  for (const p of m.parts) {
    const res = await fetch(partUrl(p), { cache: 'no-store' });
    if (!res.ok || !res.body) throw new Error(`download failed (${res.status})`);
    const reader = res.body.getReader();
    const parts = [];
    for (;;) {
      const { done: end, value } = await reader.read();
      if (end) break;
      parts.push(value); done += value.length;
      onProgress(Math.min(1, done / m.bytes));
    }
    const blob = new Blob(parts);
    chunks.push(blob);
    await c.put(partUrl(p), new Response(blob, { headers: { 'content-type': 'application/octet-stream' } }));
  }
  if (m.sha256 && crypto.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', await new Blob(chunks).arrayBuffer());
    const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
    if (hex !== m.sha256) { await caches.delete(CACHE); throw new Error('model download was corrupted'); }
  }
  navigator.storage?.persist?.().catch(() => {});
}

export async function removeModel() {
  worker?.terminate(); worker = null; readyP = null;
  for (const [, p] of pending) p.reject(new Error('cancelled'));
  pending.clear();
  return caches.delete(CACHE);
}

function call(msg, transfer = []) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    worker.postMessage({ ...msg, id }, transfer);
  });
}

async function ready() {
  readyP ||= (async () => {
    const m = await meta();
    const c = await caches.open(CACHE);
    const blobs = [];
    for (const p of m.parts) {
      const r = await c.match(partUrl(p));
      if (!r) throw new Error('model not downloaded');
      blobs.push(await r.blob());
    }
    const model = await new Blob(blobs).arrayBuffer();
    worker = new Worker(new URL('./vision-worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }) => {
      const p = pending.get(data.id);
      if (!p) return;
      pending.delete(data.id);
      data.ok ? p.resolve(data) : p.reject(new Error(data.error));
    };
    worker.onerror = (e) => { for (const [, p] of pending) p.reject(new Error(e.message || 'worker failed')); pending.clear(); readyP = null; };
    await call({ type: 'init', model, input: m.input }, [model]);
  })();
  try { return await readyP; } catch (e) { readyP = null; worker?.terminate(); worker = null; throw e; }
}

/** Embedding for raw size×size RGBA pixels (used by tests to check parity with the Python build). */
export async function embedPixels(rgba) {
  await ready();
  return (await call({ type: 'embed', rgba: rgba.buffer }, [rgba.buffer])).embedding;
}

/** Rank every class for a photo (File/Blob). The bitmap is transferred to the worker and closed there. */
export async function recognise(file) {
  const [m, text] = await Promise.all([meta(), textMatrix(), ready()]);
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const { embedding } = await call({ type: 'embed', bitmap }, [bitmap]);
  return rank(embedding, text, m.classes, m.scale);
}

// ── Chrome built-in AI ──────────────────────────────────────────────
const NANO_OPTS = { expectedInputs: [{ type: 'image' }, { type: 'text', languages: ['en'] }], expectedOutputs: [{ type: 'text', languages: ['en'] }] };

/** True only when Gemini Nano is already on this device (we never trigger its multi-GB download). */
export async function nanoReady() {
  try {
    const LM = self.LanguageModel;
    if (!LM?.availability) return false;
    return (await LM.availability(NANO_OPTS)) === 'available';
  } catch { return false; }
}

/** Ask Gemini Nano what is in the photo → composer lines. */
export async function nanoDescribe(file) {
  const session = await self.LanguageModel.create(NANO_OPTS);
  try {
    const reply = await session.prompt([{ role: 'user', content: [{ type: 'text', value: NANO_PROMPT }, { type: 'image', value: file }] }],
      { responseConstraint: NANO_SCHEMA });
    return nanoLines(reply);
  } finally { session.destroy?.(); }
}

// Runs the image model off the main thread. Receives the model bytes once and
// then ImageBitmaps; returns only an embedding. Nothing is stored or sent.
import * as ort from '../vendor/ort/ort.wasm.min.mjs';
import { coverBox, toTensor } from './vision-core.js';

ort.env.wasm.wasmPaths = new URL('../vendor/ort/', import.meta.url).href;
ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
ort.env.logLevel = 'error';

let session = null, input = null;

self.onmessage = async ({ data }) => {
  const { id, type } = data;
  try {
    if (type === 'init') {
      session = await ort.InferenceSession.create(new Uint8Array(data.model), { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
      input = data.input;
      self.postMessage({ id, ok: true });
    } else if (type === 'embed') {
      if (!session) throw new Error('model not loaded');
      const size = input.size;
      let rgba;
      if (data.bitmap) {
        const canvas = new OffscreenCanvas(size, size);
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        const { dx, dy, dw, dh } = coverBox(data.bitmap.width, data.bitmap.height, size);
        ctx.drawImage(data.bitmap, dx, dy, dw, dh);
        data.bitmap.close();
        rgba = ctx.getImageData(0, 0, size, size).data;
      } else {
        rgba = new Uint8ClampedArray(data.rgba); // already size×size (tests)
      }
      const pixels = new ort.Tensor('float32', toTensor(rgba, size, input.mean, input.std), [1, 3, size, size]);
      const out = await session.run({ pixels });
      const embedding = out.embedding.data.slice();
      pixels.dispose?.(); out.embedding.dispose?.();
      self.postMessage({ id, ok: true, embedding }, [embedding.buffer]);
    }
  } catch (e) {
    data.bitmap?.close?.();
    self.postMessage({ id, ok: false, error: String(e?.message || e) });
  }
};

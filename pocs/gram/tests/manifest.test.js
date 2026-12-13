import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';

const web = (p) => new URL(`../web/${p}`, import.meta.url);
const manifest = JSON.parse(readFileSync(web('manifest.webmanifest'), 'utf8'));
const pngSize = (p) => { const b = readFileSync(web(p)); assert.equal(b.toString('ascii', 1, 4), 'PNG', `${p} is a PNG`); return [b.readUInt32BE(16), b.readUInt32BE(20)]; };

test('manifest has what Chrome needs for install and the richer install UI', () => {
  for (const k of ['id', 'name', 'short_name', 'start_url', 'display', 'theme_color', 'background_color', 'icons', 'screenshots', 'shortcuts']) assert.ok(manifest[k], k);
  const purposes = manifest.icons.map((i) => i.purpose);
  assert.ok(purposes.includes('maskable'), 'maskable icon');
  assert.ok(manifest.icons.some((i) => i.sizes === '192x192') && manifest.icons.some((i) => i.sizes === '512x512'));
  assert.ok(manifest.screenshots.some((s) => s.form_factor === 'wide') && manifest.screenshots.some((s) => s.form_factor === 'narrow'));
});

test('every manifest image exists with its declared size; screenshots meet Chrome limits', () => {
  for (const img of [...manifest.icons, ...manifest.screenshots, ...manifest.shortcuts.flatMap((s) => s.icons || [])]) {
    assert.ok(existsSync(web(img.src)), `${img.src} exists`);
    if (img.type !== 'image/png') continue;
    const [w, h] = pngSize(img.src);
    assert.equal(`${w}x${h}`, img.sizes, `${img.src} declared size`);
  }
  for (const s of manifest.screenshots) {
    const [w, h] = s.sizes.split('x').map(Number);
    assert.ok(w >= 320 && h >= 320 && w <= 3840 && h <= 3840, `${s.src} within 320–3840 px`);
    assert.ok(Math.max(w, h) / Math.min(w, h) <= 2.3, `${s.src} aspect ratio ≤ 2.3`);
    assert.equal(s.form_factor === 'wide', w > h, `${s.src} orientation matches form_factor`);
  }
});

test('service worker precaches files that exist, and index.html preloads every module', () => {
  const sw = readFileSync(web('sw.js'), 'utf8');
  const shell = JSON.parse(sw.match(/const SHELL = (\[[\s\S]*?\]);/)[1].replace(/'/g, '"').replace(/,\s*\]/, ']'));
  for (const f of shell) if (f !== './') assert.ok(existsSync(web(f)), `precached ${f} exists`);
  const html = readFileSync(web('index.html'), 'utf8');
  const lazy = ['vision.js', 'vision-worker.js']; // loaded on first photo only
  for (const f of readdirSync(web('lib')).filter((x) => !lazy.includes(x))) assert.ok(html.includes(`<link rel="modulepreload" href="lib/${f}">`), `modulepreload lib/${f}`);
  assert.match(html, /interactive-widget=resizes-content/);
});

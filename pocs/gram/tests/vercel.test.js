import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const cfg = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));

// Vercel parses `source` with path-to-regexp and rejects the project at import
// time if a pattern is invalid (e.g. "/(index.html|app.js)"). Keep to the two
// shapes we use: a literal path, or a literal prefix followed by "(.*)".
test('vercel.json header sources use patterns Vercel accepts', () => {
  for (const h of cfg.headers) {
    assert.match(h.source, /^\/[A-Za-z0-9_\-./]*(\(\.\*\))?$/, `unsupported source pattern: ${h.source}`);
    assert.ok(h.headers.length > 0);
  }
});

test('vercel.json serves web/ with no build and the privacy headers', () => {
  assert.equal(cfg.outputDirectory, 'web');
  assert.equal(cfg.buildCommand, '');
  assert.equal(cfg.installCommand, '');
  const all = cfg.headers.find((h) => h.source === '/(.*)').headers;
  const csp = all.find((h) => h.key === 'Content-Security-Policy').value;
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /connect-src 'self' https:\/\/world\.openfoodfacts\.org;/);
  // Must match the page's own meta CSP so behaviour is identical locally and live.
  const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
  const meta = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1];
  assert.equal(csp.replace(/; frame-ancestors 'none'$/, ''), meta);
});

# Gram — private, precise calorie tracking

Type what you ate — `2 eggs, 1 slice toast, 10g butter` — or **snap a photo of your plate**,
and Gram weighs it out item by item, in grams, before anything is logged. Every number
stays editable.
No account, no server, no analytics: your log lives in your browser and nowhere else.

## Why it's precise

- **Grams, not guesses.** Each item resolves to an exact weight (`2 large eggs → 100 g`)
  and nutrients are computed from per‑100 g reference values. Estimated portions
  (e.g. "a bowl", "a handful") are marked `~` so you know to check them.
- **Reference data:** ~230 foods and plated dishes, from USDA FoodData Central. A test checks
  every entry's energy against its macros (Atwater) to catch typos.
- **Label‑exact foods:** add any packaged food from its label (per 100 g or per
  serving — Gram converts), or scan its barcode.
- **Unknown stays unknown.** If a food isn't recognised it is shown as *Not found*
  with an *Add food* button — never silently guessed.
- **History is frozen.** Logged entries store their numbers, so editing a food later
  doesn't rewrite past days.
- **Honest matching.** A partial match (`tuna sandwich → Tuna`) is labelled *closest match*
  with a one‑tap *Add* for the real thing; typos get *Did you mean…* suggestions.
- **Targets:** Mifflin–St Jeor × activity, with a goal offset (−550 kcal/day ≈ 0.5 kg/week),
  or type your own number. kg/cm or lb/ft‑in.

## Photo → calories, on your device

Tap the camera button (or paste / drop a picture on the input). Gram recognises the food
**inside your browser** — the photo is never uploaded and never saved — and adds a typical
portion of each pick to the composer, where you can check the grams before logging.

- **Gram's own model** (works in any modern browser): an OpenCLIP ViT‑B/32 image encoder,
  quantised to int8 (96 MB), running in a Web Worker on WebAssembly. It downloads **once,
  only after you agree**, from this site — then it works offline. Remove it in Settings.
  It compares the photo with ~150 dishes and foods and shows up to three guesses.
  Measured on Food‑101 test photos (95 dish classes, 2,970 images): **80 % top‑1, 93 % top‑3**.
  About 0.5 s per photo on a laptop CPU.
- **Chrome's built‑in AI** (Gemini Nano, desktop Chrome where it's already installed): if
  available, Gram asks it to list every food on the plate with a gram estimate — still
  entirely on‑device. Gram never triggers its download.
- **Honest limits:** a photo can't weigh food, and photo apps
  underestimated meals by ~345 kcal on average in an American Society for Nutrition study, mostly hidden
  oils and sauces. Portions are defaults ("1 bowl ramen = 600 g") — adjust them, or
  type the meal when you know what's in it.
- Rebuild the model: `tools/build_vision.py` (classes in `tools/photo-classes.json`).

## Everything else

Day‑by‑day log with a week strip · log to past days · edit grams or move an item between
meals after logging · delete with undo · one‑tap re‑log of recent foods · weight log with a
90‑day trend line (latest weight feeds your targets) · edit or delete your own foods ·
follows you into the next day if left open past midnight.

## Why it's private

- All data is in `localStorage` on your device. Export / Import is a JSON file you hold;
  *Delete everything* wipes it.
- A Content‑Security‑Policy makes the browser refuse to load or send anything except
  the app's own files. The single exception is the **optional** barcode lookup on
  [Open Food Facts](https://world.openfoodfacts.org), which asks first (or can be
  allowed in Settings), sends only the barcode digits, and saves the result locally
  so it works offline afterwards.
- Photos are decoded in memory, shrunk to 224×224 for the model and dropped. Nothing about
  them is written to storage; the e2e suite checks that no request carries a body and that
  the only cache is the model's own files.
- Camera frames for barcode scanning are read on‑device by the browser's
  `BarcodeDetector` and never recorded. Where that API is missing (e.g. iOS Safari),
  type the digits instead.
- Works offline and installs to the home screen (PWA).

## Chrome

- **Install:** an *Install* button appears in the header when Chrome offers it (replacing
  Chrome's mini-infobar). The manifest has an `id`, a maskable icon, phone + desktop
  screenshots (Chrome's richer install dialog), a **Log food** app shortcut
  (long-press the icon), and `launch_handler` so relaunching focuses the open window.
- **Your data is protected from eviction:** after the first log Gram asks for persistent
  storage, so Chrome won't clear it to free disk space (granted silently to installed or
  engaged sites). Settings shows the current status.
- **Android:** the keyboard resizes the page instead of covering the input
  (`interactive-widget=resizes-content`); barcode formats are checked with
  `BarcodeDetector.getSupportedFormats()` before scanning.
- **Desktop:** two-column layout from 960 px, `/` jumps to the input, the tab / app window
  title shows kcal left.
- **Speed:** every module is `modulepreload`ed, so Chrome fetches them in parallel.
  Lighthouse on the live site: 100 / 100 / 100 / 100 (mobile).

## Use it

```sh
npm start          # http://localhost:8080
npm test           # unit: parser, food data, targets, storage, barcode mapping
npm run e2e        # end-to-end in headless Chromium (needs `playwright`)
```

No dependencies and no build step — `web/` is the whole app.

## Deploy on Vercel (Git)

One-time setup, in the Vercel dashboard:

1. **Add New… → Project → Import** `rohithIlluri/POC-S`.
2. **Root Directory:** `pocs/gram` (click *Edit* next to it). Framework preset: *Other*.
   Leave build/install/output empty — [`vercel.json`](vercel.json) sets them.
3. **Deploy.** You get `https://<project>.vercel.app`.

After that it's automatic: every push to `master` → production, every other branch → a
preview URL. `vercel.json` here overrides the repo-root one (which turns Git deploys off
for the rest of the monorepo), and its `ignoreCommand` skips the build unless something
under `pocs/gram/` changed, so other POCs' commits never redeploy Gram.

It also serves the same Content-Security-Policy as an HTTP header, plus `Referrer-Policy`,
`Permissions-Policy` (camera only, for barcodes) and HSTS, and keeps `sw.js` uncached so
updates reach installed copies.

Check a live deployment with the full browser suite:

```sh
GRAM_URL=https://<project>.vercel.app npm run e2e
```

On a phone, open the URL and choose **Add to Home Screen** to install it.

## Typing guide

| You type | Gram reads |
|---|---|
| `2 eggs` | 2 × large egg = 100 g |
| `150g rice` / `rice 150 g` / `180 rice` | 150 g / 150 g / 180 g cooked white rice |
| `1 medium banana`, `half an avocado`, `½ cup oats` | named portions per food |
| `4 oz salmon`, `250 ml milk` | unit conversions (density for liquids) |
| `toast and butter, coffee with milk` | splits on `,` `and` `with` `+` and new lines |

## Layout

```
web/
  index.html, app.css, app.js   UI
  sw.js, manifest.webmanifest   offline + install
  lib/foods.js                  reference foods (per 100 g)
  lib/parse.js                  text → weighed items
  lib/nutrition.js, targets.js  math
  lib/store.js                  local storage, import sanitising
  lib/lookup.js                 optional Open Food Facts lookup
  lib/vision*.js                photo recognition (worker, Gemini Nano, pure helpers)
  model/                        food model (ONNX, split), class embeddings
  vendor/ort/                   onnxruntime-web (MIT), served from this site
tools/                          model build script + photo class list
tests/                          node:test unit suites + a tiny static server
tests/e2e/                      browser tests: logging, editing, days & midnight, weight,
                                barcode consent, export/import, hostile import, offline,
                                storage failure, CSP blocks outbound requests, layouts,
                                photo: consent, inference parity with Python, no storage/upload
```

Not medical advice.

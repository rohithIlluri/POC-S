# The interface

`vitals serve` shows one band's recordings as a small instrument: six sections (Today, Sleep, Heart, Activity, Body, Band),
all drawn from the local read-only API. Nothing leaves the machine. The page is plain ES modules and CSS, embedded in the
Go binary; there is no build step.

## Files (`internal/web/assets`)

| File | Role |
|---|---|
| `index.html` | Go template: the shell, the six empty section containers, the Bluetooth controls (needs server-supplied service ids and the CSRF token) |
| `strap.js` | The Bluetooth half, unchanged: connects to the band, streams live samples, downloads its recording, sets its clock |
| `ui.css` | Design tokens (light and dark), type, the recording component, readings, facts, motion rules |
| `ui/main.js` | Router (`#today` ...), the live status chip, a 3 s heartbeat that keeps the visible section fresh |
| `ui/store.js`, `api.js` | A small cache in front of the API; `lastNight()` picks the night that ended most recently |
| `ui/charts.js` | SVG primitives and the **recording**: channels on one time axis, one cursor reading all of them (pointer and keyboard), the draw-in animation |
| `ui/figures.js` | Sparkline, donut, stacked hours, beat-to-beat (Poincare) plot, zone bars, arc gauge, trend, histogram, battery chart |
| `ui/views/*.js` | One module per section |
| `fonts/` | Bricolage Grotesque (numbers, headings) and Atkinson Hyperlegible Next (text), both SIL OFL 1.1, self-hosted because the page makes no network calls |

## Design rules

- **One colour per signal, everywhere:** heart rose, REM violet, deep indigo, light sky, awake amber, temperature ember,
  beat data teal, battery green. Stage colours also differ in lightness, and every chart names its rows and axes in text.
- **The recording is the one surface.** Everything else is open typography separated by hairlines.
- **Honesty is visible.** Estimates carry a tag; low-confidence stages are faded; gaps in the recording are shown as grey bands,
  not interpolated; anything not validated (blood oxygen, steps) is explained, not shown.
- **Motion has two jobs only:** the recording writes itself once per range (the pen leads the drawing edge), and the live pulse
  beats at the real heart rate. Everything else that moves answers a tap. `prefers-reduced-motion` turns all of it off.
- **Charts are drawn at their real pixel size** and redrawn on resize, so text is never stretched; hour labels shorten on phones.
- **No inline styles or scripts** (the CSP is `default-src 'none'; style-src 'self'; script-src 'self'; font-src 'self'`).

## API the interface reads (all GET)

`/api/health` `/api/status` `/api/day` `/api/sleep` `/api/battery` `/api/trend` `/api/history/status` `/api/profile`
`/api/signals?from&to&step` (heart rate, movement, skin temperature, the band's sleep state and beat-data counts, rolled up per step)
`/api/beats?from&to&max` (adjacent beat pairs with RMSSD, SD1, SD2).

Record lookups by time go through a per-minute index (`strapdb.RecordsInTime`), which rebuilds itself from the records when empty.
The band numbers its heart records and its 25 Hz pulse records with separate counters, so a binary search over record numbers does not work.

## Working on it

Each change to an asset needs `go build` (they are embedded). Check light and dark, phone width, and `prefers-reduced-motion`.
A note from building it: when browser-driving tools report a page stuck at one frame per second and screenshots that never finish,
the browser tab is wedged; open a fresh tab before suspecting the page.

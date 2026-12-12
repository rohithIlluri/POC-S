# POC-S

A collection of proof-of-concept projects. Each POC is self-contained in its own directory under `pocs/` with its own README, dependencies, tests, and a path-scoped CI workflow — nothing at the repo root belongs to any single POC.

## POCs

| POC | Description | Status |
|---|---|---|
| [`pocs/ccr`](pocs/ccr) | Multi coding tools router — classifies a coding prompt by task type/complexity and runs it with Claude Code or Codex on a matched model | ✅ Active |
| [`pocs/aipet`](pocs/aipet) | Local AI-usage companion — a terminal "pet" that reads Claude Code / Codex session logs on-device to coach token spend, rank a local leaderboard, and seed the *Codelings* game. Fully local, zero network surface | ✅ Active (v1.0.0) |
| [`pocs/sparkroom`](pocs/sparkroom) | Multiplayer-AI workspace — pitch an idea, it becomes a live room where humans and an AI peer chat and co-write one shared draft, with every edit attributed and undoable. Runs as a Claude.ai Artifact | ✅ Active (v0.1.0) |
| [`pocs/signalhire`](pocs/signalhire) | Application authenticity engine — triages a folder of job applications into genuine effort / mass-generated / needs review using document forensics, layout fingerprinting, hidden-text detection, JD-mirroring and cross-applicant clustering. Assistive only, never auto-reject | ✅ Active (v0.1.0) |
| [`pocs/tap`](pocs/tap) | Tap-to-connect social network — two phones prove they met with a signed proximity handshake; backend, protocol (Go + JS vectors), venue-burst simulator and a two-phone browser demo of the MVP | ✅ Active (MVP) |
| [`pocs/gram`](pocs/gram) | Private, precise calorie tracker — type a meal, get every item weighed in grams from USDA reference data; barcode scan, custom label foods, daily targets. Static offline web app; all data stays on the device | ✅ Active (v0.1.0) |

## Conventions

- **One directory per POC** (`pocs/<name>/`), fully self-contained: own `package.json` / `go.mod` (or equivalent), own README with setup/usage, own tests.
- **One branch + one PR per POC**, squash-merged so master history reads as one commit per meaningful change.
- **Path-scoped CI**: each POC gets its own workflow (`.github/workflows/ci-<name>.yml`) filtered on `pocs/<name>/**`, so unrelated POCs never trigger or break each other's builds.
- **Root stays minimal**: this index, shared repo config (`.github/`, `.gitignore`, `LICENSE`), nothing else.
- **Retired POCs** move to `pocs/archive/<name>/` (history stays intact) and get marked 🗄️ in the table instead of being deleted.

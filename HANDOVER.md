# Vivent (video_tech): Handover

> **Read this file first.** It describes the current state of the repo, how to run and
> verify it, how far it is from the original vision and project plan, and the gaps
> before production. Work through section 4 in order. When you close a gap, update this
> file in the same commit (tick the box and note the commit), so the next agent picks
> up where you stopped.

Last full audit: **2026-11-03**, at commit `b9b5d52` (the default branch
`phase-2-roles-and-permissions` and `claude/peaceful-edison-4e75lp` were identical at audit time).

---

## 1. What this is

A self-hosted live-streaming platform for celebrations. A host creates an event and gets
an **Event ID**. The host invites each camera device (phone, browser, or RTMP/SRT encoder
such as an ATEM Mini), starts the event, and switches which feed is "on air". Guests watch
via a viewer link, chat, and RSVP. Recordings can be downloaded during a retention window.
An internal super-admin manages host accounts and monitors everything.

| Part | Path | Notes |
| --- | --- | --- |
| Control plane API | `server.js`, `src/`, `src/routes/` | Node 22 + Express, PostgreSQL, Redis. Schema in `db/schema.sql`, applied idempotently on boot |
| Media (self-hosted) | `infra/srs/` | SRS: RTMP/SRT/WebRTC ingest, HLS/WebRTC playback. HTTP hooks → `src/routes/hooks.js` |
| Media (cloud test profile) | `src/cloudMedia.js` | `MEDIA_PROVIDER=livekit` swaps SRS for LiveKit Cloud (see `docs/FREE_CLOUD_SETUP.md`) |
| Recording | `src/recording.js` | ffmpeg pulls RTMP from SRS → 10 s `.ts` segments in `RECORDINGS_DIR`. **SRS mode only** |
| Web app | `web/` | React 19 + Vite. Host studio, production console, device publisher, `/admin` |
| Legacy/compat pages | `public/` | `watch.html` (guest viewer + chat), `rsvp.html`, `app.html` (PWA shell), `index.html` (ops) |
| Mobile | `mobile/vivent_mobile/` | Flutter app (Android tested; iOS scaffold only, see P0-3) |
| SDK | `sdk/flutter/vivent_sdk/` | Dart client used by the app |
| Deploy profiles | `docker-compose.yml` (local), `+ docker-compose.wifi.yml` (LAN), `docker-compose.internet.yml` + `infra/internet/` (public HTTPS + TURN), `render.yaml` (free cloud test) |
| Docs | `docs/` | `START_HERE.md` (product flow), `API.md`, `VERIFICATION.md`, `ROADMAP.md`, `VISION_GAP_ANALYSIS.md` (**stale**, see section 3) |

Key concepts: **event** → many **sources** (`event_sources`, one per camera) → one
**program** (`program_cuts`, the on-air source) → **viewers**. Delegated roles
(`co_host`, `operator`, `moderator`, `photographer`) are event-scoped grants
(`event_access`, `src/permissions.js`). Devices pair with one-time 24 h invitations
(`event_devices`).

---

## 2. Run and verify

Prerequisites: Node 22+, PostgreSQL 14+, Redis 6+, ffmpeg. Docker for the full media stack.
Flutter for mobile and the SDK.

```bash
npm ci && npm --prefix web ci
cp .env.example .env                       # change every secret
docker compose up -d --build               # api + postgres + redis + srs
# open http://localhost:3000/ (studio), /admin, /watch.html
```

Tests (they use scratch stores `vivent_test` / Redis db 15 and `vivent_browser_test` / Redis db 14):

```bash
createdb vivent_test && createdb vivent_browser_test
TEST_DATABASE_URL=postgres://<user>@localhost:5432/vivent_test npm test
TEST_DATABASE_URL=postgres://<user>@localhost:5432/vivent_browser_test npm run web:e2e
npm run sdk:test && npm run mobile:test     # need Flutter
npm run media:e2e                           # needs the running Docker stack
```

### Results of the 2026-11-03 audit

| Check | Result |
| --- | --- |
| `npm ci`, `npm --prefix web ci` | OK |
| `npm test` (backend, security, multi-device e2e) | **40 / 40 passed** |
| `npm run web:build` (`tsc && vite build`) | OK. Warnings: `index` chunk 835 KB, `hls` 592 KB |
| `npm run web:e2e` (Playwright: host flow + super-admin flow) | **2 / 2 passed** |
| `docker compose config` (local, local+wifi, internet) | Valid |
| `npm audit --omit=dev` (root) | **3 vulnerabilities**: `body-parser` (high), `qs`, `ip-address` (moderate) |
| `npm audit` (web) | **2 high**: `vite 7.0–7.3.6`, `source-map-js`. `VERIFICATION.md` says "zero". That is no longer true |
| Flutter SDK / mobile tests, APK build | **Not run** (no Flutter in the audit environment). Last recorded pass: `docs/VERIFICATION.md`, 26 Sep 2026 |
| Docker media stack / `media:e2e` | **Not run** (no Docker daemon in the audit environment) |

---

## 3. Where we stand against the original vision and plan

Sources: `Vision Document - Vivent Streaming and Celebration Media Platform - v1.pdf` (not in
the repo; the section numbers follow `docs/VISION_GAP_ANALYSIS.md`) and `docs/PROJECT_PLAN.md`.
`VISION_GAP_ANALYSIS.md` was written before recording, multi-source, switching, chat UI and
accounts landed, so **use this table instead**. Fix the old doc as part of P1-8.

Legend: ✅ built · 🟡 partial · ⬜ not started

| # | Vision area | Status | Reality in code |
| --- | --- | --- | --- |
| 2 | Event & streaming foundation | ✅ | Event IDs, lifecycle, start/end, join/leave, search |
| 2 | Guest list + RSVP | ✅ | `routes/guests.js`, `routes/rsvp.js`, `public/rsvp.html` |
| 2 | Invitation **delivery** (WhatsApp/email/SMS) | ⬜ | Links are copied/shared by hand (`share_plus` on mobile). No sending service |
| 3 | Multiple simultaneous sources | ✅ | `event_sources`, per-device invitations, RTMP/SRT/WebRTC per source |
| 4 | Live viewing | 🟡 | One-way HLS/WebRTC viewer + optional muted camera grid. **No** two-way guest video, **no** PiP (in the plan's Epic 3) |
| 5 | Multi-camera production | 🟡 | Manual "Put on air" switching (`PUT /events/:id/program`, `ProductionConsole.tsx`), fallback to Main. **No** AI director. Health = up/down + publisher bitrate only |
| 6 | Event chat | 🟡 | API with pin, delete, mute, remove. Guest UI in `watch.html`, host moderation in web studio. **3 s polling**, no websocket. No chat in the mobile app. No auto-close retention |
| 7 | Recording & storage | 🟡 | SRS mode: per-source `.ts` segments, toggle, retention days, list/download API. **Disabled in LiveKit mode.** Local disk only (no object storage), no replay player (raw `.ts` download). Retention job bug (P0-6) |
| 8–14 | AI photos, guest photo discovery, highlights, understanding, memory curation, AI invitations, gift discovery | ⬜ | Nothing yet (roadmap phases 5, 6, 8) |
| 15 | Roles & permissions | ✅ | co_host / operator / moderator / photographer grants. Host-only `manage_access`. Immediate revocation |
| 16 | Vivent-to-Vivent communication | ⬜ | Not started |
| 17 | Safety & moderation | 🟡 | Admin terminate/ban/suspend with an audit trail, rate limits, validation. **No AI content moderation** |
| 18 | Reliability & continuity | ✅/🟡 | Dropout → `starting` (not `ended`), multi-source keeps the event live, health checks, graceful shutdown. No alerting, no redundant ingest |
| 19 | Low-bandwidth / global | 🟡 | Bunny CDN signed-token design (`docs/CDN_AND_TLS.md`). **Never deployed or load-tested in production** |
| 20 | Notifications | ⬜ | No push/email/SMS/WhatsApp layer |
| 21–22 | Post-event experience, social sharing | ⬜ | Only recordings download |
| 23–24 | Host dashboard, operator experience | ✅ | Web studio: events, devices, previews, program, guests, chat, recordings |
| 25 | Analytics | 🟡 | Viewer metrics, drop-off, bandwidth estimate per event (admin report). No chat/geo analytics |
| — | Accounts | 🟡 | Email/password hosts, super-admin, internal account creation. **No email verification, no password reset** |

Project plan (`docs/PROJECT_PLAN.md`) epics: 1 infra ✅ locally (dedicated server, TLS and
Bunny CDN **not provisioned**). 2 control plane ✅. 3 mobile 🟡 (Android only, no PiP, no
iOS). 4 admin/analytics ✅. 5 load test 🟡 (synthetic script only), pilot and cutover ⬜.

**Bottom line:** the streaming core (create → invite cameras → go live → switch → watch → record)
is built and tested on a LAN and in Docker. It has **never run on a public server with real
phones on cellular networks**. Everything AI-related, notifications and post-event features
are still roadmap.

---

## 4. Gaps to production (work in this order)

### P0: blockers for a real public launch

- [ ] **P0-1 No public deployment has been done.** `docker-compose.internet.yml` + Caddy + TURN
  (`infra/internet/`, `docs/INTERNET_DEPLOYMENT.md`) has been validated with `config` only.
  To close: provision the server (the plan names Hetzner), DNS, TLS, TURN over TLS, firewall
  (`HOOK_ALLOWED_CIDRS`, SRS API not public), set `WEBRTC_CANDIDATE_IP` to the public IP, then
  run `npm run media:e2e` against it and a **physical-device test on cellular** (two phones
  + one RTMP encoder, a viewer on another network).
- [ ] **P0-2 Backups, monitoring, alerting: none exist.** Add scheduled `pg_dump` (or managed
  Postgres PITR) with a restore drill. Copy recordings off-box (S3/R2/Bunny Storage). Add
  uptime checks on `/health`. Add metrics and alerts for API 5xx, SRS ingest failures, disk
  usage of the recordings volume, CPU and egress.
- [ ] **P0-3 iOS app cannot use the camera.** `mobile/vivent_mobile/ios/Runner/Info.plist` has
  no `NSCameraUsageDescription` / `NSMicrophoneUsageDescription`, so iOS kills the app on
  first camera access. iOS has never been built or tested. Add the keys, set the bundle
  ID and signing, and test on a device.
- [ ] **P0-4 Android release is debug-signed.** `android/app/build.gradle*` release uses
  `signingConfigs.debug` (Flutter TODO). Create an upload keystore (keep it out of git) and
  wire `key.properties`, then set the application ID and versioning for the Play Store.
- [ ] **P0-5 Account security basics.** There is no password reset and no email verification
  (both need an email provider, which also unblocks invitation delivery and notifications).
  Public signup is **open unless `PUBLIC_REGISTRATION=false`** (`src/routes/auth.js:23`).
  `render.yaml`, `docker-compose.wifi.yml` and `docker-compose.internet.yml` set it. The base
  `docker-compose.yml`, `.env.example` and a bare `npm start` leave signup open. Make the
  code default to closed when `NODE_ENV=production`.
- [ ] **P0-6 Recording retention job is wrong at scale** (`server.js` `cleanupExpiredRecordings`).
  It selects expired events with `LIMIT 100`, no `ORDER BY`, and never records that an
  event was cleaned. The same rows match every day, so once more than 100 events have
  expired, the rest may never be deleted. Add a `recordings_purged_at` column, filter on it,
  and set it after `removeExpired`. Add a test. Also, the job runs in every API instance;
  make it single-runner (advisory lock) before scaling out.
- [ ] **P0-7 Dependency advisories regressed.** Run `npm audit fix` at root and in `web/`
  (`body-parser`, `qs`, `ip-address`, `vite`, `source-map-js`). Then re-run `npm test` and
  `npm run web:e2e`, and update `docs/VERIFICATION.md`.
- [ ] **P0-8 No CI.** There is no `.github/workflows`. Add a workflow with Postgres + Redis
  services running `npm test`, `npm run web:build` and `npm run web:e2e`. Add a Flutter job for
  `sdk:test`, `mobile:test` and `flutter analyze`.

### P1: needed for a dependable product

- [ ] **P1-1 Schema migrations.** `db/schema.sql` is `CREATE … IF NOT EXISTS` plus ad-hoc
  `ALTER`s run on boot. Move to versioned migrations (node-pg-migrate, Knex or similar) before
  production data exists, so renames and backfills are safe and reviewable.
- [ ] **P1-2 Horizontal scaling assumptions.** Rate limiters use the in-memory store, the
  recording process map is in-process, and timers run per instance. That is fine on one
  node. Before running more than one API replica: use a Redis store for `express-rate-limit`,
  pin recording to one worker (or move it into SRS DVR / a recorder service), and add an
  advisory lock for jobs.
- [ ] **P1-3 Recording in cloud mode and real replay.** LiveKit mode has no recording (needs
  LiveKit Egress to object storage). In SRS mode, recordings are raw `.ts` segments on local
  disk. Add object storage, a merged MP4/HLS VOD per source, and a replay player for guests.
- [ ] **P1-4 Invitation delivery and notifications** (vision §2, §20). Pick an email
  provider first (it also serves P0-5), then WhatsApp/SMS, then push (FCM/APNs) for
  "event starting / started / recording ready".
- [ ] **P1-5 Chat transport.** Guests and hosts poll every 3 s. Move to SSE or WebSocket
  (Redis pub/sub fan-out) before large events. Add chat to the mobile app. Add the
  post-event chat close window from the roadmap.
- [ ] **P1-6 Viewer experience gaps from the plan.** Picture-in-Picture on mobile playback
  (Epic 3) and a stream-health indicator for operators (bitrate/frame drops from SRS stats,
  roadmap Phase 2).
- [ ] **P1-7 CDN and load test.** Bunny pull zone + token auth (`docs/CDN_AND_TLS.md`) is
  designed but not provisioned. Run `scripts/loadtest.sh` / `docs/LOAD_TESTING.md` against
  the deployed stack and record the concurrency limits.
- [ ] **P1-8 Docs are partly stale.** `docs/VISION_GAP_ANALYSIS.md` still says recording,
  multi-source, chat UI and roles are "not started". `docs/ROADMAP.md` Phase 2/3 status is
  behind the code. `docs/VERIFICATION.md` claims zero audit findings. Update them from
  section 3 of this file.

### P2: code health and repo hygiene

- [ ] `web/src/*.tsx` is very dense: 42 lines over 300 characters, with whole components on
  one line. Format it (Prettier) and split the large components before adding features.
- [ ] Two UIs coexist: the React `web/` app and large hand-written `public/*.html`
  (`app.html` is 1,276 lines). Decide which survives and migrate `watch.html`/`rsvp.html`
  into `web/`, or document why they stay static.
- [ ] Code-split the web bundle (835 KB main + 592 KB hls.js). Lazy-load hls.js and
  livekit-client.
- [ ] Remove tracked personal or tooling files: `.claude/settings.local.json` (contains a
  local DB username) and `Codex Image 4 Sept 2026, *.png` in the repo root. Move
  `Vivent-Help-Guide.docx` under `docs/` or convert it to Markdown.
- [ ] The vision PDF referenced by the roadmap is not in the repo. Add it (or a summary) under `docs/`.

### Later: vision features (roadmap phases 5–11)

AI photo extraction and guest photo discovery (with consent), highlights and short clips,
event understanding, memory albums and the post-event space, social sharing with watermarks,
AI invitation creation, gift concierge, Vivent-to-Vivent chat and calls, AI safety
moderation (a **hard requirement before any rollout involving minors**), redundant ingest.
See `docs/ROADMAP.md` for sequencing. Recording (P1-3) and notifications (P1-4) come first.

---

## 5. Rules for the next agent

1. Never point tests at a real database. The suites wipe `vivent_test` / `vivent_browser_test` and Redis dbs 14/15.
2. Secrets never go in git. Production refuses to boot with `dev-only` or short (<32 char) secrets and without `HOOK_ALLOWED_CIDRS` in SRS mode (`server.js`). Keep those guards.
3. `WEBRTC_CANDIDATE_IP` must be a literal IP, never a hostname (see `.env.example`).
4. API changes: update `docs/API.md`, the Dart SDK (`sdk/flutter/vivent_sdk`) and `web/src/api.ts` together. Mobile and web share one API.
5. After any change, run at least `npm test` and `npm run web:e2e`. For media-path changes, also run `npm run media:e2e` against the Docker stack.
6. Update this file when you close a gap.

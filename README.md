# Vivent Self-Hosted Live Streaming Platform

> This repository is the single source of truth for the Vivent web client,
> Flutter mobile client and SDK, backend, and media stack. See
> [docs/PROJECT_STRUCTURE.md](docs/PROJECT_STRUCTURE.md) before moving it.

A self-hosted stack for streaming celebrations: guests receive an **Event ID**
when the invitation is created, the host taps **Start Event** when the time
comes, and guests tap **Join Celebration** to watch. The same Event ID carries
the broadcast whether the host publishes from a phone or from an ATEM Mini.

## Quick start

```bash
cp .env.example .env      # then change every secret
docker compose up -d --build
open http://localhost:3000/watch.html      # guests
open http://localhost:3000/                # operators (token: ADMIN_TOKEN)
```

That brings up the control plane, Postgres, Redis, and the SRS media server.
The schema applies itself on boot and a bootstrap publisher is seeded from
`BOOTSTRAP_PUBLISHER_API_KEY`.

Without Docker, point `DATABASE_URL` and `REDIS_URL` at a local Postgres 14+ and
Redis 6+, run `npm install && npm start`, and run SRS separately with
[infra/srs/srs.conf](infra/srs/srs.conf).

### End-to-end in four calls

```bash
API=http://localhost:3000
TOKEN=$(curl -sS -X POST $API/api/v1/auth/token -H 'Content-Type: application/json' \
  -d '{"apiKey":"dev-only-publisher-api-key"}' | node -pe 'JSON.parse(require("fs").readFileSync(0)).token')

# 1. Invitation created -> Event ID guests will use
curl -sS -X POST $API/api/v1/events -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"title":"Priya & Arjun","hostName":"Priya"}'

# 2. Host taps Start Event
curl -sS -X POST $API/api/v1/events/<EVENT_ID>/start -H "Authorization: Bearer $TOKEN"

# 3. Any encoder publishes to the returned ingest URL (see the encoder guide)
# 4. Guest joins
curl -sS -X POST $API/api/v1/events/<EVENT_ID>/join -H 'Content-Type: application/json' -d '{}'
```

Or skip straight to a synthetic broadcast: `./scripts/loadtest.sh publish 1`.

## How it fits together

```
 Mobile app / OBS / ATEM / YOLOBox / GoPro / Teradek
            │  RTMP · RTMPS · SRT
            ▼
        SRS media server ──on_publish──> control plane  (is this key valid?
            │                                 │          is the event terminated?
            │  HLS · FLV · WebRTC             │          is the publisher banned?)
            ▼                                 ├─ Postgres  events, sessions, telemetry
        Bunny CDN (token auth)                └─ Redis     live state, concurrency
            │
            ▼
        Guests: watch.html / mobile player  ──join/leave──> concurrency + drop-off
```

The media server holds no authority of its own. Every publish and pull-playback
request is authorized by the control plane over `http_hooks`, so terminating an
event or banning a publisher takes effect on the next frame rather than the next
deploy.

## What is built here

| Epic | Status |
| --- | --- |
| 1 — Infrastructure & media server | SRS config (RTMP/RTMPS/SRT in, HLS/FLV/WebRTC out), Docker Compose, CDN + TLS + firewall guide. Hardware procurement is yours. |
| 2 — Backend control plane | Complete: Event ID lifecycle, JWT publisher auth, stream-key validation, ingest authorization hooks, join/search/playback. |
| 3 — Mobile & encoder integration | Encoder profiles for every camera class, viewer page with Picture-in-Picture, join and event-search flows. The **native iOS/Android app lives in your existing repo** — [docs/API.md](docs/API.md) is the contract it calls. |
| 4 — Admin dashboard & analytics | Complete: live monitoring, terminate/ban with audit log, post-event reports with concurrency, drop-off, and egress estimates. |
| 5 — QA, load testing, migration | Synthetic load generator and a cutover checklist. Running the pilot is an operational step. |

## Documentation

- [docs/API.md](docs/API.md) — the contract the mobile app implements
- [sdk/flutter/vivent_sdk](sdk/flutter/vivent_sdk) — Flutter/Dart client SDK implementing that contract
- [docs/ENCODER_PROFILES.md](docs/ENCODER_PROFILES.md) — OBS, ATEM Mini, YOLOBox, GoPro, Teradek, native mobile
- [docs/CDN_AND_TLS.md](docs/CDN_AND_TLS.md) — Bunny pull zone, token auth, TLS, firewall rules
- [docs/LOAD_TESTING.md](docs/LOAD_TESTING.md) — capacity testing and the pilot cutover checklist
- [docs/DEMO_RUNBOOK.md](docs/DEMO_RUNBOOK.md) — next-week demo setup, multi-device procedure, and fallback
- [docs/PROJECT_PLAN.md](docs/PROJECT_PLAN.md), [docs/ROADMAP.md](docs/ROADMAP.md), [docs/DEPLOYMENT_STRATEGY.md](docs/DEPLOYMENT_STRATEGY.md) — the original plan

## Event IDs

`EV-MF25GG-SAZ8Y67M` — a 6-character time block plus 40 bits of entropy, in
Crockford base32 (no I, L, O or U) so an ID survives being read aloud and
retyped into the app's search box. Uniqueness is enforced by a `UNIQUE`
constraint with retry rather than by entropy alone, so IDs are safe to treat as
permanent and never collide across the 1–2 year window the product requires.

## Tests

```bash
createdb vivent_test          # Postgres 14+ and Redis 6+ running locally
npm test
```

17 tests walk the full lifecycle against real Postgres and Redis: token
exchange, invitation creation, ID uniqueness under a concurrent burst, search,
stream-key rejection, RTMP and SRT publishes, join/leave concurrency, encoder
dropout and resume, post-event reporting, terminate, and ban.

`TEST_DATABASE_URL` and `TEST_REDIS_URL` override the targets. The suite
truncates its tables on start — point it at a scratch database.

## Before production

`NODE_ENV=production` refuses to boot while any `dev-only-` secret is still in
place. Also required: TLS in front of the API and origin, the SRS API (1985) and
`/hooks/srs/*` restricted to the media server, and `BUNNY_TOKEN_KEY` set so
playback URLs are signed. See [docs/CDN_AND_TLS.md](docs/CDN_AND_TLS.md).

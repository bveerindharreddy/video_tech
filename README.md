For the public multi-phone test deployment, see [Internet deployment](docs/INTERNET_DEPLOYMENT.md). The host can switch the program feed while viewers optionally open a grid of all live cameras. Public hosting requires the supplied Linux HTTPS/TURN stack and external-network acceptance.

# Vivent Self-Hosted Live Streaming Platform

> This repository is the single source of truth for the Vivent web client,
> Flutter mobile client and SDK, backend, and media stack. See
> [docs/PROJECT_STRUCTURE.md](docs/PROJECT_STRUCTURE.md) before moving it.

A self-hosted stack for streaming celebrations: guests receive an **Event ID**
when the invitation is created, the host taps **Start Event** when the time
comes, and guests tap **Join Celebration** to watch. The same Event ID carries
the broadcast whether the host publishes from a phone or from an ATEM Mini.

## Host and camera workflow

Start with [the end-to-end guide](docs/START_HERE.md): create a host account,
create an event, issue one invitation per device, start the event, and select
the audience feed. Android devices can publish on local Wi-Fi without a host
API key. The web studio shows connected devices, live previews, and program
selection. Use `npm run wifi:up` to launch the Wi-Fi build.

## Quick start

```bash
cp .env.example .env      # then change every secret
docker compose up -d --build
open http://localhost:3000/watch.html      # guests
open http://localhost:3000/                # host/operator web studio
```

That brings up the control plane, Postgres, Redis, and the SRS media server.
The schema applies itself on boot and a bootstrap publisher is seeded from
`BOOTSTRAP_PUBLISHER_API_KEY`.

For phones on the same Wi-Fi, set `PUBLIC_HOST` and `WEBRTC_CANDIDATE_IP` in
`.env` to this computer's LAN IPv4 address before `docker compose up -d`.
Open `http://<LAN-IP>:3000/` on other devices; the Android app's Server URL
must use that same address. The web studio's viewer-link button then copies a
LAN-reachable link. Camera access in a remote browser requires HTTPS (or
localhost); the native app can publish over the LAN HTTP demo setup.

Create an event, add one source per camera, and give each external encoder its
own RTMP server/key or SRT URL from the web production console. Phones using
the Flutter app select their own source. The operator's **Put on air** control
selects one live feed; both web and mobile viewers follow the selection and
fall back to Main if it disconnects. With recording enabled, per-source `.ts`
segments are kept in the `recordings-data` Docker volume. Authorized operators
can list/download them through `/api/v1/events/:id/recordings`.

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
| 3 — Mobile & encoder integration | Flutter app and SDK in this repository, one source per phone or encoder, viewer page with Picture-in-Picture and host-selected on-air feed. |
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

44 backend, security, and static tests cover the lifecycle against real Postgres and Redis: token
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

### Dashboard verification and release gates

See [docs/VERIFICATION.md](docs/VERIFICATION.md) for the tested dashboard flows,
repeatable browser tests, and remaining media/deployment gates. Production now
requires `HOOK_ALLOWED_CIDRS` for private SRS hook access and secrets of at least
32 characters. Set `TRUST_PROXY` to your actual proxy addresses; forwarded IP
headers are not trusted by default. Gifting and AI memory generation are not
implemented and are explicitly labelled in the dashboard.

## Accounts, sharing and replay

- **Password reset and email confirmation.** Set `SMTP_URL` (for example
  `smtps://user:password@smtp.example.com:465`), `MAIL_FROM` and
  `PUBLIC_WEB_URL`. Hosts then get *Forgot password?* links by email, and
  self-registered accounts must confirm their address before signing in.
  Without `SMTP_URL`, nothing is emailed: an administrator issues a one-time
  reset link (valid 24 hours) from **Reset link** on the Accounts tab in
  `/admin`. A reset signs the host out of every other session.
- **Sharing.** Guest RSVP links and the viewer link have WhatsApp, Email and SMS
  buttons. They open the host's own apps with the message filled in; Vivent
  does not send these messages itself.
- **Replay.** Under **Recordings**, the host can tick *Let guests watch the
  replay after the event ends*. Once the event has ended, the viewer link plays
  the recording, with a picker for each camera. Replay is off by default and
  disappears when the recording's retention period expires.

## Free public test hosting

Use the [Supabase + LiveKit + Render setup](docs/FREE_CLOUD_SETUP.md) and `render.yaml` for the optional free cloud profile. It supports browser/mobile camera publishing and program/grid viewing. Cloud recording is disabled until durable storage and recording are configured. This profile does not replace the existing SRS Wi-Fi or Linux deployment.

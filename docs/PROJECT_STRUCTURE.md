# Vivent unified project

This portable folder produces exactly two user-facing clients:

1. `web/` — Vivent Celebration OS for hosts, co-hosts, operators, family/guests and browser viewers.
2. `mobile/vivent_mobile/` — Flutter Android/iOS app using `sdk/flutter/vivent_sdk/`.

Shared infrastructure is at the project root: `server.js`, `src/`, `db/`, `infra/srs/`, and `docker-compose.yml`. The compatibility viewer and RSVP routes in `public/` are part of the web product, not a separate application.

## Move to another machine

Copy or clone this whole folder, excluding generated `node_modules`, `build`, `.dart_tool`, and `.env` directories/files.

1. Install Docker Desktop, Node 22+, and Flutter.
2. Copy `.env.example` to `.env`; replace every secret and set `PUBLIC_HOST` plus `WEBRTC_CANDIDATE_IP` for the new machine.
3. Run `npm install` and `npm --prefix web install`.
4. Run `npm run verify`.
5. Start with `npm run stack:up` and open `http://<PUBLIC_HOST>:3000/`.
6. Build Android with `npm run mobile:apk -- --dart-define=VIVENT_BASE_URL=http://<PUBLIC_HOST>:3000 --dart-define=VIVENT_PUBLISHER_API_KEY=<key>`.

## Shared event model

Browser and mobile use the same API, event ID, publisher credential, and event-scoped access tokens. A host can grant `co_host`, `operator`, `moderator`, or `photographer` access. Each phone, browser camera, DJI/encoder, or other device is an `event_source`, so several feeds can publish simultaneously without creating another project or event.

Publisher API keys are deployment secrets and must never be committed. Family members and operators should use one-time event access tokens instead.

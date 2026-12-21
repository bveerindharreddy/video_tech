# Delivered Wi-Fi build — verification

Verified locally on 2026-09-25. Start with [START_HERE.md](START_HERE.md) for the product flow and connection instructions.

## Product flow delivered

Email/password account creation and sign-in → owned event list → persisted event creation → per-device camera invitations → connected-device roster → host starts event → devices publish → live previews/program switching → shared viewer → recording downloads/end event.

Each invitation is claimed once, expires after 24 hours, and yields a camera-scoped session. Camera sessions cannot manage the event or read other cameras' stream keys. Device presence comes from heartbeats; “sending video” comes from actual SRS ingest hooks. Revocation removes the source and stops its access. A delayed disconnect from an old connection no longer takes a reconnected camera offline.

The Android app and Dart SDK implement account login/registration, owned events, camera invitation pairing, heartbeat, WebRTC offer exchange, stop/disconnect, host device management, and program selection. Host phone publishing uses the same scoped device flow.

## Results

- Backend/security/static tests: **35 passed**.
- Browser acceptance: **passed** account creation, event creation, two independent device connections, saved guests/chat, revocation, reload/sign-out, and responsive layout.
- Actual media acceptance: **passed** two simultaneous browser WebRTC test-video feeds into SRS, HLS playback in a separate viewer, program switching, nonempty recording download, stopping a camera, and audience fallback.
- Flutter SDK: **12 passed**, plus a live SDK account/pairing/heartbeat/revocation test against the running server. The legacy externally configured SDK live suite remains skipped; the Docker media acceptance is a separate actual media test.
- Mobile widget test and Flutter static analysis: **passed**.
- Web production bundle, Docker image/stack, and Android APK: **built**.
- API health: PostgreSQL and Redis up; Android installer served successfully over the Wi-Fi address.

The media test found and fixed a real playback failure: Chromium advertised native HLS support but failed on the live source. The viewer now prefers bundled hls.js, starts playback when the manifest is ready, and handles recovery. The player library is served locally, so Wi-Fi playback does not depend on downloading it from a public CDN. The recording input timeout also now allows time for the first media/keyframe to arrive.

## Reproduce

```bash
npm test
npm run web:e2e
npm run sdk:test
npm run mobile:test
npm run mobile:apk
npm run wifi:up
npm run media:e2e
```

The backend tests use `vivent_test` and Redis database 15. Browser acceptance uses `vivent_browser_test` and Redis database 14. These are scratch stores; never point tests at production. `media:e2e` runs against the active stack (`LIVE_MEDIA_URL` overrides localhost:3000). With internal registration, supply a dedicated test host through `MEDIA_HOST_EMAIL` and `MEDIA_HOST_PASSWORD`; otherwise it registers a test host. It creates and ends its own event. The live SDK test accepts `VIVENT_HOST_EMAIL` and `VIVENT_HOST_PASSWORD` through Dart defines alongside `VIVENT_BASE_URL`.

## Operational limits

- This is the same-Wi-Fi build requested for the first stage. A public internet deployment still needs trusted HTTPS, public media routing/ICE, TURN where required, secret and hook configuration, backup/monitoring, and capacity validation.
- The APK is suitable for local installation/testing and uses the repository's existing debug signing configuration. An owned signing key is required for production distribution.
- Physical phones/cameras and cellular networks were not attached during the automated acceptance run. Synthetic cameras sent real media through the running stack; hardware testing is a separate acceptance step.
- Browser cameras on a LAN need trusted HTTPS. The Android app supports the current local HTTP server. The invitation page explains this before consuming its one-use token.
- Accounts do not yet have email verification/password-recovery delivery. Viewer links are shareable access handles, not authenticated private-room membership.
- Gifting, AI highlights, and selfie discovery are outside the delivered streaming flow.

## Internal administration verification

- 36 backend tests pass, including administrator/host role isolation, public-signup blocking, internal account creation, suspension/restoration/deletion, immediate device revocation, audit attribution and administrator session revocation.
- Both browser workflows pass: host event/device flow and super-admin account management, monitoring tabs, reload/sign-out, and mobile layout.
- The admin dashboard is deployed at `/admin`; local Wi-Fi registration is restricted to internal account creation.

## Full regression — 26 September 2026

Passed: 36 backend tests; two browser workflows (host and super admin); the real two-camera media acceptance test; 12 SDK unit tests; one SDK live-server device test; one mobile widget test. Both Dart analyzers report no issues. Root production dependencies and the complete web dependency tree report zero npm audit vulnerabilities. Web build succeeds.

The live media test verified real WebRTC ingest through SRS, HLS playback, program switching, camera-disconnect fallback, and nonempty authorized recording downloads. It used synthetic browser cameras. The temporary internally provisioned verification account was revoked after the run. Health checks report PostgreSQL and Redis up.

Corrected Android signup visibility to follow server registration policy and updated live-test authentication for internally managed accounts. Optional legacy external SDK live coverage remains skipped; the new device SDK live test ran explicitly against this server.

The updated Android release APK built successfully and is served by the Wi-Fi installer endpoint (HTTP 200). It retains the existing test signing configuration.

## Internet support and camera grid

Implemented per-device TURN REST credentials (24-hour expiry), fresh ICE credentials before web/native publishing, and an additional private SRS candidate for the colocated relay to avoid cloud/Docker NAT hairpinning. Public viewer views now include all live playback URLs for the optional muted camera grid; the host-selected program remains the default feed.

38 backend tests pass. Both host/admin browser workflows pass. The real two-camera acceptance test also passes with `iceTransportPolicy=relay` and a TCP-only TURN URL: camera ingest, both grid videos, program switching, recording download, disconnect fallback and grid cleanup. This relay acceptance ran on the local Docker network; it is not a cellular-network or public-TLS acceptance result.

The standalone Linux internet compose configuration validates, Caddy validates the HTTPS proxy configuration, and deployment secret generation/permissions/overwrite protection pass. The Android app builds successfully with fresh ICE settings. Actual public deployment, DNS/certificate issuance, external TURN TLS and physical cellular testing remain pending the user's server access and domain.

Final confirmation: the restored Wi-Fi stack passes the two-camera media/grid acceptance and live SDK test without TURN. The temporary relay container was removed, and temporary verification account access was revoked. The deployment archive is available at `dist/vivent-internet.tar.gz` with a SHA-256 checksum.

## Launch-ready additions — 21 December 2026

Added password reset by email (or an administrator-issued link), email confirmation for self-registered accounts when SMTP is configured, WhatsApp/Email/SMS share buttons for RSVP and viewer links, and a host-controlled post-event replay built from the recorded segments.

Passed: 44 backend tests (4 new: reset flow and session cutoff, email confirmation, admin reset link, replay access and playlist); three browser workflows (new: forgot/reset screens, share links, replay toggle); the real two-camera media acceptance, now extended to end the event and play the replay in a separate viewer. `npm audit --omit=dev` reports zero vulnerabilities after upgrading body-parser and ip-address and using nodemailer 10.

Not covered: delivery through a real SMTP server, the Flutter app (it has no forgot-password screen; hosts use the web studio), and replay of recordings made before segment-duration logging (they use estimated durations).

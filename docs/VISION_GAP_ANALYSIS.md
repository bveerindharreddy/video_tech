# Vision Gap Analysis

Source: `Vision Document - Vivent Streaming and Celebration Media Platform - v1.pdf`.
This maps each section of the vision doc to what exists in this repo today,
so the roadmap rewrite is grounded in fact rather than guesswork.

Legend: ✅ Built · 🟡 Partial · ⬜ Not started

## 1. Vision (north star)
🟡 The Create → Attend → Watch slice of the journey is real and solid. Invite,
Communicate, Interact, Capture, Understand, Personalize, Remember, Share are
all still ahead.

## 2. Event & Streaming Foundation
✅ **Built.** Every invitation gets a unique `event_id`/`event_uuid`
(`db/schema.sql`, `src/eventIds.js`). Events carry a single lifecycle
(`scheduled → starting → live → ended`) that chat, recordings, etc. can hang
off later. Host creates the event via the API, a stream key is issued, guests
find it by ID or search (`src/routes/events.js`), join/leave is tracked.
🟡 Missing: RSVP, a real guest list/invite object, and delivering the
invitation through WhatsApp/email/SMS — right now the "invitation" is just
the API response; sharing it is manual.
⬜ Missing: the temporary event chatroom (section 6) is not wired to event
creation at all yet.

## 3. Multiple Streaming Sources & Professional Cameras
🟡 The ingest layer is genuinely protocol-agnostic — RTMP, SRT, and WebRTC all
land on the same `on_publish` hook (`src/routes/hooks.js`), so a phone, a
capture-card DSLR, a GoPro, an ATEM Mini or a YoloBox all work *today* as far
as getting bytes in. `docs/ENCODER_PROFILES.md` documents this.
⬜ What's missing is the multi-source model the vision describes: one
`stream_key` per event today means **one active source at a time** — there's
no concept of several simultaneous named feeds (Stage/Bride/Groom/Entrance),
no operator role distinct from the event owner, and no "a camera drops
without killing the event" behavior beyond a single stream falling back to
`starting` and waiting for reconnect.

## 4. Live Viewing & In-Call Experience
🟡 `public/watch.html` plays back HLS/WebRTC with live viewer counts and
state badges. `public/app.html` is a mobile-shell PWA (manifest + service
worker) for the host flow.
⬜ No guest video tiles, no two-way guest participation, no host mute/camera
controls over guests, no in-call chat overlay, no Picture-in-Picture/
background continuity handling. This is currently a one-way broadcast
viewer, not the in-call experience described.

## 5. Multi-Camera Live Production
⬜ Not started. No operator switcher UI, no feed-status monitoring, no AI
director. Depends on section 3's multi-source model existing first.

## 6. Vivent Event Chat
⬜ Not started. No chat table, no routes, no moderation, no pinning.

## 7. Recording & Media Storage
⬜ Not started. SRS *can* record, but nothing in this codebase turns
recording on, stores the artifact, tracks retention, or exposes
watch/download endpoints. `stream_sessions` tracks session metadata only,
not media.

## 8. AI-Powered Photo Extraction
⬜ Not started — depends on recordings existing first.

## 9. Personalized Guest Photo Discovery
⬜ Not started — depends on section 8.

## 10. AI Event Highlights & Short Videos
⬜ Not started — depends on sections 7–8.

## 11. AI Event Understanding
⬜ Not started.

## 12. AI Memory Curation
⬜ Not started.

## 13. AI-Powered Invitation Creation
⬜ Not started. Event creation today is a plain form/API call, no NL-to-event
generation.

## 14. AI-Powered Gift Discovery
⬜ Not started. No gift catalogue, no concierge flow.

## 15. Event Roles & Permissions
🟡 Two roles exist: **publisher** (`publishers` table — effectively "host",
authenticated via API key → JWT) and **admin** (platform operator, via
`ADMIN_TOKEN`, in `src/routes/admin.js`). There is no co-host, streaming
operator/cameraman, or photographer/media-contributor role, and no
per-role permission model — a publisher can do everything on their own
events.

## 16. Vivent-to-Vivent Communication
⬜ Not started. No contacts, no 1:1 chat, no direct audio/video calling.

## 17. Privacy, Safety & AI Content Moderation
🟡 **Manual/operational safety exists**: admin can terminate an event or ban
a publisher, both force-disconnect the live ingest via SRS's API and are
logged to an append-only `admin_actions` audit trail. Rate limiting
(`src/rateLimit.js`) and input validation (`src/validate.js`) are in place.
⬜ **AI safety moderation does not exist** — no nudity/explicit-content
video analysis, no automatic protective action, no host alerting on
violations. Consent controls for face recognition are moot since no
recognition exists yet.

## 18. Livestream Reliability & Continuity
✅ **Solid foundation.** `on_unpublish` falls an event back to `starting`
(not `ended`) on a dropout so a reconnect resumes it rather than killing the
event; health checks cover Postgres/Redis; rate limiters protect the hot
paths; graceful shutdown on SIGTERM/SIGINT.
🟡 Missing: explicit stream-health alerting to host/operator, and backup/
redundant ingest for professional events (documented as future work, not
built).

## 19. Low-Bandwidth & Global Viewing
✅ CDN delivery is designed for this: `docs/CDN_AND_TLS.md` covers a Bunny
CDN pull zone with Origin Shield, correct HLS cache rules, and signed,
refreshable playback tokens (`GET /:eventId/playback`) — which is exactly
what lets a long celebration keep playing without re-joining. HLS/adaptive
delivery through SRS handles bandwidth adaptation.
🟡 Not yet load-tested at scale in this repo beyond `docs/LOAD_TESTING.md`'s
synthetic publish script.

## 20. Event Status & Notifications
⬜ Not started. No push/WhatsApp/email/SMS notification layer exists yet —
state changes are only visible to clients that are actively polling.

## 21. Post-Event Experience
⬜ Not started, beyond the event record itself remaining queryable after
`ended`. No replay, highlights, photos, wishes, or unified memory space.

## 22. Social & Memory Sharing
⬜ Not started. No sharing flows, no vertical clip generation, no watermarking.

## 23. Host Dashboard
🟡 `public/index.html` ("Vivent Operations") covers the **operator/admin**
side well: live counts, event table with state badges, terminate/ban
actions, per-event reports (joins/leaves, watch time, drop-off, bandwidth
estimate). There is no **host-facing** dashboard yet (a host only sees their
own events via `GET /api/v1/events/mine`) — no guest list, RSVP status,
chat, or privacy settings surface for the host specifically.

## 24. Streaming Operator Experience
⬜ Not started as a distinct role/UI — collapses into section 15's missing
operator role and section 5's missing multi-camera switcher.

## 25. Event Analytics
🟡 **Meaningfully built** for viewer-side metrics: total/peak/concurrent
viewers, unique viewers, average watch time, drop-off rate, a per-minute
join/leave timeline, and bandwidth/egress estimates — all in
`GET /api/v1/admin/events/:eventId/report`.
⬜ Missing because the underlying features don't exist yet: chat activity,
photo/highlight engagement, gift activity, geographic distribution.

## 26. Professional Event Capability
✅ Nothing in the data model restricts event type — `title`/`description` are
freeform, so weddings, corporate events, etc. are already representable.
The gap is entirely in the *capabilities* (multi-camera, operators, AI)
listed above, not in event-type support.

## 27. Key Product Principles
- **One Event, One Digital Identity** — ✅ true today for what exists (event,
  stream, viewers); will need extending as chat/media/gifting land.
- **Mobile First, Professional Ready** — 🟡 mobile-first ingest works; the
  professional multi-camera side doesn't exist yet.
- **AI as an Assistant** — ⬜ no AI features shipped yet.
- **Live + Post-Live as One Experience** — ⬜ post-live is currently empty.
- **Guests Are Participants** — 🟡 guests can watch and be counted; no chat,
  contribution, or gifting yet.
- **Simple Live Screen** — ✅ `watch.html` is intentionally minimal.
- **Reliability Is Core** — ✅ genuinely reflected in the reconnect/health/
  rate-limit design.
- **Privacy & Safety by Design** — 🟡 operational controls exist; AI-driven
  safety does not yet.
- **Design for Scale** — 🟡 CDN/token design points the right way; unproven
  under real load.
- **Build for the Vision** — 🟡 schema and route structure don't yet reserve
  room for chat/media/roles tables — worth doing as those phases land so
  each addition doesn't require reshaping what exists.

## Summary

**Strong foundation, narrow slice of the vision.** What's built is a
production-grade version of *one* corner of the north star: create an event,
stream into it from anything, watch it reliably at scale, and monitor it as
an operator. That corner is done well — proper auth, reconnect handling,
signed CDN playback, real analytics, an audit trail.

Everything that makes Vivent "the intelligent digital layer of a
celebration" rather than "a streaming endpoint" — chat, recording, AI
photos/highlights/understanding, memory curation, roles beyond host/admin,
direct messaging, gifting, notifications, AI safety — is still ahead. See
`docs/ROADMAP.md` for the sequencing.

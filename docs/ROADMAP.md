# Delivery Roadmap

Sequenced against the product vision in
`Vision Document - Vivent Streaming and Celebration Media Platform - v1.pdf`,
and against what's actually in this repo today — see
`docs/VISION_GAP_ANALYSIS.md` for the section-by-section audit this roadmap
is built on. Phases are ordered by dependency (chat before AI-on-chat,
recording before photo extraction, multi-source ingest before multi-camera
production), not by calendar weeks — durations are rough sizing, not commitments.

## Phase 0 — Foundation & Single-Source Streaming ✅ Done
Already shipped, kept here for continuity:
- One `event_id` per invitation, connected event lifecycle (`scheduled →
  starting → live → ended`).
- Protocol-agnostic ingest (RTMP/SRT/WebRTC) — phone, DSLR/capture-card,
  GoPro, ATEM Mini, YoloBox all publish through the same `on_publish` hook.
- Reconnect-safe dropout handling, health checks, rate limiting.
- CDN delivery with signed, refreshable playback tokens (Bunny + Origin
  Shield), adaptive HLS.
- Viewer join/leave tracking, admin dashboard, per-event analytics
  (watch time, drop-off, concurrency, bandwidth estimate), publisher ban /
  event terminate with audit trail.

## Phase 1 — Guest List, RSVP & Event Chat 🟡 In progress
Closes the biggest gap in the "Invite → Communicate" leg of the journey.
- ✅ Guest list + token-based RSVP (`POST/GET /events/:id/guests`,
  `GET/POST /rsvp/:token`) — no guest login, the invite token is the
  credential. RSVP tally (by status and by attendee count) on the roster view.
- ✅ Event chat (`/events/:id/chat/*`) — join, post, poll for messages;
  host-only pin, soft-delete, mute, and remove. Chat identity reuses the same
  `viewerId` handle a guest already gets from joining the stream, so it's one
  identity across watching and chatting, not a second login.
- ⬜ Invitation delivery/share links for WhatsApp, email, SMS — the API
  returns `inviteToken`, actually sending it through those channels is still
  manual/client-side.
- ⬜ Configurable post-event chat retention window — chat currently stays
  open until the event is terminated; no auto-close timer yet.
- ⬜ Announcements as a distinct pinned-message affordance in a client UI —
  the API supports pinning, no UI consumes it yet (no chat UI exists in
  `public/` yet at all — this phase so far is API-only).

## Phase 2 — Event Roles & Multi-Source Ingest 🟡 In progress
Unlocks professional events; a prerequisite for Phase 3's production tooling.
- ✅ Roles beyond host/admin: co-host, operator/cameraman, photographer,
  moderator — each a scoped permission set (`src/permissions.js`), granted by
  the host per event without transferring ownership. A delegate exchanges a
  one-time access token for an event-scoped JWT
  (`POST /auth/event-token`); revocation is immediate because the grant row
  is re-read on every request. `manage_access` is host-only, so a delegate
  can never escalate.
- ✅ Multiple simultaneous named camera feeds per event (Stage, Bride, Groom,
  Entrance, ...), each with its own ingest name and stream key
  (`/events/:id/sources`). Every event keeps a primary feed whose ingest name
  is the Event ID, so existing encoder setups are untouched and pre-existing
  events are backfilled on boot.
- ✅ Per-source session tracking and liveness; the event stays `live` while any
  feed is publishing, so one camera dropping mid-ceremony no longer interrupts
  the celebration.
- ⬜ Selecting *which* feed reaches the audience — the primary feed is still
  the program. Operator switching and the AI director are Phase 4.
- ⬜ Richer per-source health signals (bitrate, frame drops) beyond up/down;
  needs SRS statistics polling.

## Phase 3 — Recording & Media Storage
Everything AI-driven downstream depends on this existing first.
- Record every livestream by default (host can disable).
- 15/30-day configurable retention; watch and raw-footage download during
  the retention window.
- Recording resilience across temporary streaming interruptions.

## Phase 4 — Multi-Camera Live Production
Builds the operator experience on top of Phase 2's multi-source model.
- Operator view of all incoming feeds, manual camera selection/switching,
  per-source status.
- AI-assisted director: suggest the best current feed, notify the operator;
  optional AI Auto-Director mode later, operator override always available.

## Phase 5 — AI Photo & Highlight Extraction
- Curated best-photo extraction from recordings (sharp, well-composed,
  open-eyed, deduplicated).
- Personalized guest photo discovery via selfie upload + recognition,
  subject to consent controls.
- AI-generated event highlight reel and short/vertical clips, host review
  and approval before sharing.
- AI event understanding (scene/segment detection, speech/applause/music)
  as the shared substrate powering extraction, highlights, and search.

## Phase 6 — Memory Curation & Post-Event Experience
- Combine professional footage, livestream recording, AI photos, and guest
  uploads into a categorized memory album (Couple, Family, Ceremony, Candid,
  Dance, Guests, Behind the Scenes).
- Unified post-event space: replay, highlights, photos, wishes/messages,
  relevant chat history, download/sharing controls.
- Social sharing flows (photos, clips, highlights) with Vivent watermarking
  and privacy-setting enforcement per shared asset.

## Phase 7 — Notifications
- Event lifecycle notifications (starting soon, started, interruption/
  recovery, recording/photos/highlights available, retention expiring, host
  announcements).
- Delivery via push first, WhatsApp/email/SMS layered in afterward.

## Phase 8 — AI-Powered Invitation Creation & Gift Discovery
Independent of the streaming pipeline; can run in parallel with Phases 4–7
if resourcing allows.
- Natural-language event creation: AI drafts event details, invitation copy,
  RSVP/reminder/sharing suggestions; host edits and confirms.
- AI gift concierge: recommend from Vivent's catalogue by occasion,
  recipient, relationship, and budget.

## Phase 9 — Vivent-to-Vivent Communication
Independent of events; can also run in parallel with earlier AI phases.
- Contact discovery (Vivent vs. non-Vivent, invite flow for the latter).
- 1:1 private chat, audio/video calling, call history, standard call
  controls, incoming calls outside any event.
- Privacy controls (block/report) and a seamless hand-off into gifting from
  a direct conversation.

## Phase 10 — AI Safety Moderation
Deferred until there's a live video AI pipeline to build on (Phase 4/5), but
tracked as a hard requirement before any broad rollout involving minors.
- Continuous nudity/explicit-content analysis on host and guest video.
- Automatic protective action (block video, restrict participant, escalate
  to host/moderator) with alerting and escalation on repeat violations.
- Consent-gated face/image recognition for everything built in Phase 5+6.

## Phase 11 — Scale & Professional Hardening
- Backup/redundant ingest for professional events.
- Load-validated concurrency targets beyond today's synthetic script
  (`docs/LOAD_TESTING.md`).
- Deeper professional-event analytics (chat activity, photo/highlight
  engagement, gift activity, geographic distribution).
- Confirm the event-type-agnostic data model holds for the full list in
  vision section 26 (weddings through hybrid/corporate events) under real
  production load.

## Milestones
- **M0 (done):** Single-source streaming platform operational — create,
  stream, watch, monitor.
- **M1:** Guests can RSVP and talk to each other and the host before/during
  the event (Phase 1).
- **M2:** Professional events — multiple cameras, operator roles, a
  recorded and downloadable event (Phases 2–4).
- **M3:** The celebration has a post-event life — AI photos, highlights, a
  memory album, notifications (Phases 5–7).
- **M4:** Vivent works standalone as a celebration concierge and comms app,
  not just a streaming tool (Phases 8–9).
- **M5:** Safety, scale, and professional-grade reliability hardened for
  broad rollout (Phases 10–11).

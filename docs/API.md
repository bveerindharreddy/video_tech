# Control Plane API

Base path `/api/v1`. All bodies are JSON.

## The flow the mobile app follows

```
 invitation created ──> POST /events                 ──> Event ID + stream key
 host taps "Start"  ──> POST /events/:id/start       ──> ingest endpoints
 encoder connects   ──> media server on_publish hook ──> state becomes "live"
 guest taps "Join"  ──> POST /events/:id/join        ──> signed playback URLs
 host stops         ──> POST /events/:id/end         ──> state becomes "ended"
```

An event moves `scheduled → starting → live → ended`. `starting` means armed but
not yet receiving frames — an encoder dropout returns a live event to `starting`
so a reconnect resumes it. Only an explicit end, or an operator terminate,
reaches `ended`.

## Authentication

| Caller | Credential |
| --- | --- |
| Mobile app / publisher (host) | `Authorization: Bearer <JWT>` from `POST /auth/token` |
| Cameraman / co-host / photographer | `Authorization: Bearer <JWT>` from `POST /auth/event-token` |
| Guest | none — join and search are public |
| Platform operator | `Authorization: Bearer <ADMIN_TOKEN>` |
| Media server | none, but `/hooks/srs/*` must be firewalled to the media server |

Publisher rows and access grants are both re-read on every request, so a ban or
a revoked grant takes effect immediately rather than when the JWT happens to
expire.

### `POST /auth/token`

```json
{ "apiKey": "..." }  →  { "token": "eyJ...", "publisher": { "id": 1, "name": "Vivent Mobile App" } }
```

### `POST /auth/event-token`

```json
{ "accessToken": "ea_..." }
  →  { "token": "eyJ...", "eventId": "EV-...", "role": "operator",
       "label": "Ravi", "permissions": ["manage_stream"] }
```

What a delegate trades their access token for. The resulting JWT is scoped to
one event and one role: it cannot create events, cannot reach another event,
and expires after `EVENT_ACCESS_TTL` (default 24h).

## Events

### `POST /events` — publisher

Called when the invitation is created, long before the celebration. Body:
`title` (required), `hostName` (required), `description`, `scheduledFor` (ISO 8601).

Returns the event plus `streamKey`, `ingest` (RTMP / RTMPS / SRT) and `playback`.

Event IDs look like `EV-MF25GG-SAZ8Y67M`: a 6-character time block plus 40 bits
of entropy, in Crockford base32 (no I, L, O, U) so they survive being read aloud
and retyped. Uniqueness is enforced by a `UNIQUE` constraint with retry, not by
entropy alone — the ID is safe to treat as permanent.

### `GET /events?q=&limit=` — public

Powers the event search box. An exact Event ID match sorts first; otherwise
matches on title and host name. With no `q`, returns upcoming and live events.

### `GET /events/:eventId` — public

Event state and current viewer count. Never includes the stream key.

### `GET /events/:eventId/credentials` — host, or delegate with `manage_stream`

Stream key and all ingest endpoints. The only route that discloses the key.

### `POST /events/:eventId/start` — host, or delegate with `manage_stream`

The "Start Event" button. Arms the event and returns ingest endpoints. Idempotent.

### `POST /events/:eventId/end` — host, or delegate with `manage_stream`

Ends the event for good.

### `POST /events/:eventId/join` — public

"Join Celebration". Body may carry a previously issued `viewerId` to avoid
double-counting a reconnect; otherwise one is minted. Returns signed `playback`
URLs when live, `null` when the host has not started yet — guests routinely open
the invitation early, so clients poll `GET /events/:id` until `state` is `live`.

### `POST /events/:eventId/leave` — public

Body: `viewerId`. Decrements concurrency. Use `navigator.sendBeacon` so the
count still drops when a tab closes.

### `GET /events/:eventId/playback` — public

Fresh signed URLs for a live event. Lets a long stream outlive its CDN token.

## Camera feeds (multi-camera ingest)

An event can receive several simultaneous feeds — a phone, a DSLR through an
encoder, a GoPro, an ATEM Mini — each with its own ingest name, its own stream
key, and a label the production team chooses (Stage, Bride, Groom, Entrance).

Every event is created with one **primary** feed whose ingest name *is* the
Event ID and whose key is the event's `streamKey`. That is the feed the Event ID
has always carried and what guests play back, so existing encoder setups are
unaffected by multi-camera ingest. Additional cameras get
`<eventId>-<suffix>` names.

**Which feed reaches the audience is not yet selectable** — the primary feed is
the program. Operator switching and the AI director are Phase 4.

| Route | Caller | Purpose |
| --- | --- | --- |
| `POST /events/:eventId/sources` | `manage_stream` | Add a camera. Body: `label`. Returns the feed with its `streamKey` and full `ingest` endpoints. |
| `GET /events/:eventId/sources?credentials=true` | `manage_stream` | All feeds with live status and `liveCount`. Keys and endpoints only when `credentials=true`. This is what a switcher UI polls. |
| `PATCH /events/:eventId/sources/:sourceId` | `manage_stream` | Rename. Body: `label`. Safe mid-event — ingest names are random suffixes, never derived from the label, so an already-configured encoder keeps working. |
| `DELETE /events/:eventId/sources/:sourceId` | `manage_stream` | Retires a camera; its key stops authorizing ingest immediately. The primary feed cannot be removed (409). |

`GET /events/:eventId/credentials` also returns a `sources` array with every
feed's endpoints, alongside the unchanged top-level primary-feed fields.

### Feed liveness and event state

Each feed opens its own `stream_sessions` row, and the event stays `live` while
**any** feed is publishing. A camera dropping mid-ceremony closes only that
feed's session — the event leaves `live` for `starting` only when the last feed
stops. This is what keeps one failed camera from interrupting a celebration.

## Event roles & delegated access

A host can authorize someone to act on a single event without handing over
ownership (vision section 15). A delegate is never a publisher row: they cannot
create events of their own, and they lose everything the moment the host
revokes the grant.

| Role | Permissions |
| --- | --- |
| `co_host` | `manage_stream`, `manage_chat`, `manage_guests`, `contribute_media` |
| `operator` (cameraman) | `manage_stream` |
| `moderator` | `manage_chat` |
| `photographer` | `contribute_media` |

`manage_access` is held by the owning host alone and appears in no delegated
role, so a delegate can never widen access or lock the host out.

| Route | Caller | Purpose |
| --- | --- | --- |
| `POST /events/:eventId/access` | host only | Body: `role` (one of the above), `label` (who this is). Returns the grant plus `accessToken` — **disclosed exactly once**; only its hash is stored, so a lost token is replaced by granting again. |
| `GET /events/:eventId/access` | host only | All grants for the event with their role, permissions, revoked state, and `lastUsedAt`. Never re-discloses tokens. |
| `POST /events/:eventId/access/:grantId/revoke` | host only | Body: `reason`. Takes effect immediately — the delegate's existing JWT stops working on the next request. |

Routes that accept a delegate as well as the host:

| Permission | Routes |
| --- | --- |
| `manage_stream` | `GET /events/:id/credentials`, `POST /events/:id/start`, `POST /events/:id/end`, `POST /events/:id/webrtc/offer`, all of `/events/:id/sources` |
| `manage_chat` | `GET /events/:id/chat/participants`, message pin/delete, participant mute/remove |
| `manage_guests` | all of `/events/:id/guests` |

## Guest list & RSVP

Named invitees, distinct from the anonymous `viewerId` used for watch
telemetry. No guest login — the invite token *is* the credential.

| Route | Caller | Purpose |
| --- | --- | --- |
| `POST /events/:eventId/guests` | `manage_guests` | Add an invitee: `name` (required), `contact`, `partySize` (default 1). Returns the guest plus `inviteToken`. |
| `GET /events/:eventId/guests` | `manage_guests` | Full roster plus an RSVP tally (`summary`) and attendee-count tally (`attendeeSummary`), each keyed `pending`/`yes`/`no`/`maybe`. |
| `DELETE /events/:eventId/guests/:guestId` | `manage_guests` | Removes a guest from the list. |
| `GET /rsvp/:token` | public | What the guest sees when they open their invite link — event details plus their current RSVP status. |
| `POST /rsvp/:token` | public | Body: `status` (`yes`/`no`/`maybe`, required), `note`. Re-answering overwrites the previous response. |

The host builds the share link (WhatsApp/email/SMS) from `inviteToken`
client-side; delivery integration is future work.

## Event chat

One conversation per event, open from invitation creation onward. A guest's
chat identity reuses the same `viewerId` handle from `POST /events/:id/join`
— no second login. A publisher token belonging to the event owner is
recognized as the host automatically on join.

| Route | Caller | Purpose |
| --- | --- | --- |
| `POST /events/:eventId/chat/join` | public (host auto-detected via bearer token) | Body: `viewerId` (reuse an existing one or omit to mint one), `displayName` (required for guests, defaults to the host's name for the host). Re-joining with the same `viewerId` just refreshes the display name. |
| `GET /events/:eventId/chat/messages?after=&limit=` | public | Messages oldest-first, deleted ones excluded. `after` (a message id) paginates forward for polling clients. |
| `POST /events/:eventId/chat/messages` | public | Body: `viewerId`, `body`. Requires having joined first; rejected if muted or removed. |
| `GET /events/:eventId/chat/participants` | `manage_chat` | Full participant list with mute/removed state. |
| `POST /events/:eventId/chat/messages/:messageId/pin` | `manage_chat` | Body: `pinned` (default `true`). |
| `DELETE /events/:eventId/chat/messages/:messageId` | `manage_chat` | Soft-deletes a message; body: `reason`. |
| `POST /events/:eventId/chat/participants/:participantId/mute` | `manage_chat` | Body: `muted` (default `true`). Blocks further posting without removing chat history. |
| `POST /events/:eventId/chat/participants/:participantId/remove` | `manage_chat` | Removes a participant from the chat entirely. |

## Admin

All require the admin token. `X-Admin-Actor` is recorded in the audit log.

| Route | Purpose |
| --- | --- |
| `GET /admin/overview` | Event counts by state, live concurrency, publisher totals |
| `GET /admin/events?state=&limit=` | Event list with live and peak viewers |
| `POST /admin/events/:id/terminate` | Ends the event, force-disconnects the encoder, blocks re-publish |
| `GET /admin/events/:id/report` | Post-event report — sessions, audience, drop-off timeline, egress estimate |
| `GET /admin/publishers` | Publishers with event counts and ban state |
| `POST /admin/publishers/:id/ban` | Bans and ends every live event that publisher owns |
| `POST /admin/publishers/:id/unban` | Restores access |
| `GET /admin/actions` | Operator audit log |

## Media server hooks — `POST /hooks/srs/*`

`on_publish` is the ingest gate: it resolves the stream name to a camera feed,
matches that feed's own stream key, rejects terminated events and banned
publishers, opens a `stream_sessions` row against the feed, and flips the event
live. `on_unpublish` closes that feed's session and returns the event to
`starting` **only when it was the last live feed**. `on_play` gates pull
playback, resolving through the same feed table so an operator monitoring an
individual camera is authorized like any viewer. Each responds `{"code": 0}` to
allow, non-zero to deny, which is the contract SRS expects.

Concurrency is counted through join/leave, not these hooks — HLS playback never
triggers `on_play`, so counting both would double-count app viewers.

## `GET /health`

Returns 200 only when Postgres and Redis both answer; 503 otherwise. Suitable as
a load balancer health check.

## Host accounts and individual camera devices

- `POST /api/v1/auth/register` — `{name, email, password}`; password 12–128 characters. Returns a publisher session; passwords are salted/scrypt hashed.
- `POST /api/v1/auth/login` — `{email, password}`; returns a publisher session.
- `GET /api/v1/auth/me` — validates the host bearer token and returns the host identity.
- `GET /api/v1/config` — public web origin used in shared links.
- `GET /api/v1/events/:eventId/devices` — authorized stream manager; roster with `connected`, `live`, `claimed`, `lastSeenAt`, and `sourceId`.
- `POST /api/v1/events/:eventId/devices` — `{label}`; atomically creates a source and a one-use 24-hour invitation. `inviteToken` is shown only in this response; only its hash is stored.
- `DELETE /api/v1/events/:eventId/devices/:deviceId` — revokes device access, retires its source/key, and requests media disconnection.
- `POST /api/v1/device/connect` — `{inviteToken, deviceName}`; atomic claim returning a device-scoped JWT. The same link cannot pair a second device.
- `GET /api/v1/device/session` and `POST /api/v1/device/heartbeat` — device JWT; event state, assigned source, label, and ICE servers. Send heartbeat every 10 seconds; presence expires after 35 seconds without a heartbeat.
- `POST /api/v1/device/offer` — device JWT and `{sdp}`; publishes only the assigned source. Waits for the host to start the event; returns 409 before that.
- `POST /api/v1/device/stop` — stops this camera's media connection while retaining its device session.
- `POST /api/v1/device/disconnect` — clears presence. Closing/disconnecting a device does not end the event.

Device clients must stop media capture on 401/403 and when leaving the camera screen. The camera invitation is carried in the URL fragment (`/camera#invite=...`) and removed from browser history after successful pairing. Android can parse the origin and fragment from the same link.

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
| Mobile app / publisher | `Authorization: Bearer <JWT>` from `POST /auth/token` |
| Guest | none — join and search are public |
| Operator | `Authorization: Bearer <ADMIN_TOKEN>` |
| Media server | none, but `/hooks/srs/*` must be firewalled to the media server |

Publisher rows are re-read on every request, so a ban takes effect immediately
rather than when the JWT happens to expire.

### `POST /auth/token`

```json
{ "apiKey": "..." }  →  { "token": "eyJ...", "publisher": { "id": 1, "name": "Vivent Mobile App" } }
```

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

### `GET /events/:eventId/credentials` — publisher, owner only

Stream key and all ingest endpoints. The only route that discloses the key.

### `POST /events/:eventId/start` — publisher, owner only

The "Start Event" button. Arms the event and returns ingest endpoints. Idempotent.

### `POST /events/:eventId/end` — publisher, owner only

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

`on_publish` is the ingest gate: it matches the stream key, rejects terminated
events and banned publishers, opens a `stream_sessions` row, and flips the event
live. `on_unpublish` closes the session and returns the event to `starting`.
`on_play` gates pull playback. Each responds `{"code": 0}` to allow, non-zero to
deny, which is the contract SRS expects.

Concurrency is counted through join/leave, not these hooks — HLS playback never
triggers `on_play`, so counting both would double-count app viewers.

## `GET /health`

Returns 200 only when Postgres and Redis both answer; 503 otherwise. Suitable as
a load balancer health check.

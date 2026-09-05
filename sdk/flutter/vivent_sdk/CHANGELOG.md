## 0.1.0

- First release. Covers the full `/api/v1` contract in docs/API.md: publisher
  and delegate auth, event lifecycle, ingest credentials, WebRTC publish
  offer, join/leave, playback refresh, camera feeds, access grants, guest
  list & RSVP, and event chat.
- `ViventViewerSession` drives the guest watch flow (join, wait for the host,
  refresh the CDN token, leave on dispose).
- `ChatService.watch` polls chat forward from the last message id.

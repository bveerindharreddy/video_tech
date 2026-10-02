# vivent_sdk

Flutter/Dart client for the Vivent self-hosted streaming control plane. It
implements the whole contract in [`docs/API.md`](../../../docs/API.md) — host
auth, event lifecycle, ingest credentials, guest join/leave, camera feeds,
delegated roles, guest list & RSVP, and event chat — plus the two stateful
flows a mobile app would otherwise have to write itself:

- **`ViventViewerSession`** — join → wait for the host to start → play →
  refresh the CDN token before it expires → leave on dispose.
- **`ChatService.watch`** — cursor-based chat polling that only fetches what
  is new.

The SDK owns no video: it hands you a signed HLS URL and ingest endpoints and
stays out of the platform-view business, so you pick the player and publisher
that suit the app (recommendations below).

## Install

```yaml
dependencies:
  vivent_sdk:
    path: ../video-tech/sdk/flutter/vivent_sdk   # or a git: ref
```

## Guest — watch a celebration

No authentication at all: joining and searching are public.

```dart
final client = ViventClient(baseUrl: 'https://stream.example.com');

class WatchPage extends StatefulWidget { ... }

class _WatchPageState extends State<WatchPage> {
  late final ViventViewerSession _session;
  VideoPlayerController? _player;

  @override
  void initState() {
    super.initState();
    _session = client.watch(widget.eventId)..addListener(_onSessionChanged);
    _session.start();
  }

  void _onSessionChanged() {
    final url = _session.hlsUrl;
    if (_session.status == ViventViewerStatus.playing && url != _loadedUrl) {
      _loadedUrl = url;               // changes when the CDN token refreshes
      _player?.dispose();
      _player = VideoPlayerController.networkUrl(Uri.parse(url!))
        ..initialize().then((_) => _player!.play());
    }
    setState(() {});
  }

  @override
  void dispose() {
    _session.dispose();               // fires POST /leave so the count drops
    _player?.dispose();
    super.dispose();
  }
}
```

`_session.status` is `waiting` (host hasn't started — guests open invitations
early), `playing`, `ended`, or `error`. `_session.event!.viewers` drives the
"N watching" badge.

**Reuse the viewer id for chat** so a guest has one identity across watching
and chatting:

```dart
await client.chat.join(eventId, viewerId: _session.viewerId, displayName: 'Ravi');
final sub = client.chat.watch(eventId).listen((batch) => setState(() => _messages.addAll(batch)));
await client.chat.send(eventId, viewerId: _session.viewerId!, body: 'Congratulations!');
```

## Host — create and run an event

```dart
await client.auth.signInWithApiKey(apiKey);   // token is installed on the client

final event = await client.events.create(
  title: 'Priya & Arjun',
  hostName: 'Priya',
  scheduledFor: DateTime.parse('2026-11-14T18:00:00Z'),
);
// event.eventId -> 'EV-MF25GG-SAZ8Y67M', printed on the invitation

// "Start Event" — idempotent, safe to retry
final armed = await client.events.start(event.eventId);
final rtmp = armed.ingest!.rtmp!;   // url + streamKey, or .combined single-field form

await client.events.end(event.eventId);
```

Persist `client.token` in secure storage and restore it with
`client.auth.restore(token)`. There is no refresh endpoint — on a 401, sign in
again.

## Publishing from the phone

Two paths, both authorized by the control plane:

**RTMP (recommended for a live broadcast).** Take `event.ingest!.rtmp!` and
feed it to a publisher package — `flutter_rtmp_publisher`,
`haishin_kit_flutter` (HaishinKit on iOS, its Android port), or your own
platform channel to HaishinKit/LibRtmp. Use `.combined` when the package takes
one URL, `url` + `streamKey` when it takes two. `ingest.rtmps` is the same over
TLS; prefer it off Wi-Fi you don't control.

**WebRTC (lowest latency, one hop).** `events.webrtcOffer` proxies an SDP
offer to the media server and returns its answer — the app never talks to the
media server's API directly:

```dart
final pc = await createPeerConnection({...});           // flutter_webrtc
await pc.addTrack(cameraTrack, localStream);
final offer = await pc.createOffer();
await pc.setLocalDescription(offer);

final answer = await client.events.webrtcOffer(eventId, offer.sdp!);
await pc.setRemoteDescription(RTCSessionDescription(answer.sdp, 'answer'));
```

Requires `manage_stream` — the host, or a delegate whose role carries it.

## Multi-camera

Every event is created with one **primary** feed whose ingest name is the
Event ID; that is the feed guests watch. Additional cameras get their own key:

```dart
final stage = await client.events.addSource(eventId, label: 'Stage');
final feeds = await client.events.sources(eventId, withCredentials: true);
// feeds.liveCount, and feed.live per camera — what a switcher UI polls
```

The event stays `live` while *any* feed is publishing, so one camera dropping
mid-ceremony does not interrupt the celebration. Which feed reaches the
audience is not selectable yet (Phase 4).

## Delegated roles

The host hands a cameraman a one-time access token; the delegate's app trades
it for an event-scoped JWT:

```dart
// Host's app
final grant = await client.events.grantAccess(eventId, role: ViventRole.operator, label: 'Ravi');
share(grant.accessToken!);   // disclosed exactly once

// Cameraman's app
final session = await client.auth.signInWithAccessToken(accessToken);
if (session.can('manage_stream')) { ... }
```

Revocation (`events.revokeAccess`) takes effect on the delegate's next
request — the grant row is re-read every time.

## Guest list & RSVP

```dart
final guest = await client.guests.add(eventId, name: 'Ravi', partySize: 2);
Share.share('https://app.example.com/rsvp/${guest.inviteToken}');

// In the guest's app, opened from that link — no login
final invite = await client.guests.invite(token);
await client.guests.respond(token, status: 'yes');

final roster = await client.guests.roster(eventId);   // summary + attendeeSummary
```

## Errors

Every non-2xx throws `ViventApiException` with the server's `statusCode` and
`message`. The ones worth branching on:

| Status | Means |
| --- | --- |
| 401 | Token expired or the publisher/grant was revoked — sign in again |
| 403 | Publisher banned, or the role lacks the permission |
| 404 | Unknown event, or an operator terminated it |
| 409 | Event already ended, or not live yet (`playback`) |
| 429 | Rate limited — join/leave, chat post, and search each have their own limiter |

## Player packages

| Need | Package |
| --- | --- |
| HLS playback | `video_player` (AVPlayer/ExoPlayer, handles adaptive HLS), or `better_player` for a fuller UI |
| Picture-in-Picture | `floating` (Android) + `video_player`'s iOS PiP |
| WebRTC publish/play | `flutter_webrtc` |
| RTMP publish | `haishin_kit_flutter` or `flutter_rtmp_publisher` |

## Tests

```bash
flutter test
```

Runs against `MockClient` with payloads copied from the server's own response
builders, so a shape change in `src/routes/*.js` breaks them rather than the
app.

Mocks only prove the SDK agrees with itself, so there is a second suite that
runs the whole flow — create, start, publish, watch, chat, multi-camera,
delegated roles, RSVP, end — against a **running control plane**:

```bash
# Postgres + Redis running, then:
createdb vivent_sdk_live
DATABASE_URL=postgres://$(whoami)@localhost:5432/vivent_sdk_live \
REDIS_URL=redis://localhost:6379/9 PORT=3010 \
BOOTSTRAP_PUBLISHER_API_KEY=live-test-publisher-key \
BUNNY_TOKEN_KEY=live-test-cdn-key CDN_HOST=cdn.local.test \
  node server.js &

flutter test test/live_test.dart \
  --dart-define=VIVENT_BASE_URL=http://localhost:3010 \
  --dart-define=VIVENT_API_KEY=live-test-publisher-key
```

`BUNNY_TOKEN_KEY` matters: without it the origin serves unsigned URLs and the
signed-URL/expiry path never runs. No media server is needed — the suite posts
the `on_publish` hook itself, byte-for-byte what SRS sends, to flip the event
live.

### Host accounts and scoped device sessions

`client.auth.register(name:, email:, password:)` and
`client.auth.signIn(email:, password:)` replace the need for a shared publisher
key in human-facing apps. Existing API-key authentication remains supported.

Use `host.events.mine()` for the host's dashboard and
`host.devices.invite(eventId, label)` for one-use camera invitations. A separate
camera client calls `devices.connect(inviteToken:, deviceName:)`, sends
`devices.heartbeat()` every ten seconds, and exchanges SDP through
`devices.offer(sdp)`. The session returns ICE server configuration and its
assigned source. `devices.stop()` stops just that feed. Stop local media on
401/403 and when leaving the screen. Host clients can list/revoke devices.

The `test/device_live_test.dart` suite can run against a real stack with
`--dart-define=VIVENT_BASE_URL=http://localhost:3000`; it registers a test account
and verifies pairing and revocation without an embedded publisher key.

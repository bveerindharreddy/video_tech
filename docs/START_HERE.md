## Internal super administrator

Open `/admin` for the separate internal admin sign-in. The Wi-Fi deployment disables public registration (`PUBLIC_REGISTRATION=false`). Existing host accounts continue to sign in normally; administrators create new hosts in Accounts.

The admin dashboard includes all host accounts, account suspension/restoration/deletion, event status and termination, device connectivity and live-feed status, viewer counts, and an operator audit log. It refreshes every five seconds. Events/devices are capped at the newest 200 records and the audit log at 100 actions.

Account deletion is a permanent access deletion: it clears the password and blocks API keys, existing sessions, invitations and team grants. Event, account and audit history remains for operations. Suspension also ends pending/live events and revokes camera/team access; restoring login does not revive ended events or revoked devices.

Administrators are separate from hosts. Provision them from the server using `node scripts/create-admin.js`, supplying JSON with `name`, `email`, and `password` through standard input. No public administrator registration exists. Passwords are hashed; admin sessions expire after two hours. Disable an administrator via the administrators database table to revoke existing sessions immediately. Never commit credential input files.

# Vivent — run a multi-device event

## Same-Wi-Fi build

The studio is served by the API container. Phones and laptops connect to the server; they do not stream through the host's browser. Each publishing device gets an independent source. The host sees connection presence separately from actual media ingestion.

1. Open the studio at the Wi-Fi URL printed by `npm run wifi:up`. For this machine's current network: **http://192.168.31.155:3000**.
2. Choose **Create an account**, then sign in with email/password. There is no shared host password or publisher key to put into devices.
3. Choose **Create event**, enter the title and host, and continue to the control room.
4. Under **Add a camera**, name the first device and create its invitation. Repeat for every camera. Each link can be claimed once, expires after 24 hours, and grants access only to that feed.
5. On Android, install **http://192.168.31.155:3000/downloads/app-release.apk**, choose **Connect another camera**, and paste that device's invitation. The server address comes from the link. Allow camera/microphone access.
6. A browser camera can use the invitation directly over HTTPS, or on the server computer via `http://localhost:3000/camera#invite=…`. Browsers block camera access on plain LAN HTTP. The LAN invitation page preserves the unclaimed invitation and guides Android users to the app.
7. Confirm each device is **Connected · ready** in the host control room. Press **Start event**. Camera operators can now press **Start camera**.
8. The dashboard changes to **Sending video** only after SRS receives the feed. Select **Put on air** to choose the audience feed. The viewer follows the host's selection and falls back to another live source when the selected camera stops.
9. Copy the **Viewer link** to a separate phone/laptop. Viewers need no host account. Keep invitation and viewer links private.
10. **Stop camera** affects one source. **End event** ends the event for all devices. Use **Recordings** for recorded segment downloads.

The Android host screen also supports account login, loading owned events, event creation, camera invitations, connected-device status, program selection, and revocation. Use the desktop studio for side-by-side video previews.

## Start or rebuild

```bash
npm install
npm --prefix web install
npm run mobile:apk
npm run wifi:up
```

Docker Desktop, Node, and the Flutter/Android toolchain must be installed. `wifi:up` detects macOS `en0`; override the address with `VIVENT_LAN_IP=192.168.x.x npm run wifi:up` if needed. The server's Wi-Fi address can change. Re-run the command after a network change and regenerate invitations with the new address. The APK is served through a read-only Docker mount; it is not committed to Git.

OBS/ATEM/other encoders use **Encoder connection settings** on their own source card. Give each encoder a separate named source. Devices can be on different networks after internet deployment; sharing the same Wi-Fi is a requirement only when the server is LAN-only.

## SDK

```dart
final host = ViventClient(baseUrl: 'http://192.168.31.155:3000');
await host.auth.signIn(email: email, password: password);
final event = await host.events.create(title: 'Conference', hostName: 'Host');
final invitation = await host.devices.invite(event.eventId, 'Stage phone');
await host.events.start(event.eventId);

// On a different device, use a separate client and the invitation token.
final camera = ViventClient(baseUrl: 'http://192.168.31.155:3000');
final session = await camera.devices.connect(
  inviteToken: invitation['inviteToken'], deviceName: 'Stage phone',
);
// Capture with flutter_webrtc, negotiate using session.iceServers,
// and send the local SDP to camera.devices.offer(sdp).
// Call devices.heartbeat() every 10 seconds and stop capture on 401/403.
```

## Internet release

Configure `PUBLIC_WEB_URL`, TLS for both the API and media origin, the public WebRTC candidate IP, and a reachable TURN relay when restrictive NAT/firewalls require it. `TURN_URL`, `TURN_USERNAME`, and `TURN_PASSWORD` are supplied only to authenticated camera sessions. Configure secret rotation, production hook restrictions, storage/backups, email verification/recovery, and your own Android signing key before public distribution. The LAN APK currently uses the repository's debug signing configuration.

## Verification

- `npm test`: backend, auth, camera isolation, lifecycle, moderation, and security.
- `npm run web:e2e`: real account creation, event creation, two independent browser camera connections, persistence, and revocation.
- `npm run media:e2e`: requires the running Docker stack; sends two actual WebRTC test-video feeds through SRS, plays HLS, switches program, verifies recording downloads, stops a camera, and checks fallback.
- `npm run sdk:test`, `npm run mobile:test`, `flutter analyze`, and `npm run mobile:apk` cover the mobile build.

Synthetic browser cameras exercise real media transport. Physical camera hardware, cellular internet delivery, and public deployment need their own acceptance run.

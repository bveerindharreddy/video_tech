# Public multi-phone test deployment

All phones join the same event through individual camera invitations. They can use different Wi-Fi networks, cellular data or hotspots. The host selects the program feed. Viewers can enable a camera grid; extra feeds start muted, and the program remains the default audio. The grid consumes additional bandwidth. Browsers require camera permission and a user tap to start; keep the camera page foregrounded and the phone awake.

## Infrastructure

Use the supplied standalone `docker-compose.internet.yml` on a Linux Docker server. The deployment includes PostgreSQL, Redis persistence, the API and web studio, SRS, Caddy HTTPS, and coturn. It does not expose the database, Redis, API port, media HTTP origin, SRS control API, or hook endpoints to the public network.

Provide a public IPv4 address and a DNS A record for a domain you control. The domain must resolve directly to this server, with no HTTP-only CDN proxy in front of TURN. Do not add an AAAA record unless IPv6 has also been configured and tested. Provide the server SSH username/alias and an authorized SSH key through your existing secure connection.

Open these inbound server/cloud firewall ports:

| Ports | Purpose |
| --- | --- |
| TCP 80, 443 | HTTPS website and certificate issuance |
| UDP 8000 | Direct camera WebRTC |
| UDP and TCP 3478 | TURN relay |
| TCP 5349 | Encrypted TURN relay |
| UDP 49160–49259 | TURN media allocations |
| TCP 1935 | Optional RTMP encoders |
| UDP 10080 | Optional SRT encoders |

SSH should be restricted to your administration source addresses. TURN uses short-lived, per-device credentials and is restricted to relaying to the streaming server's public/interface IPv4 addresses. A network that blocks all relay ports may require a separate TURN server offering TLS on port 443; this single-IP profile uses 443 for the website and 5349 for TURN TLS. No application can guarantee access through every firewall.

## Deploy

Run `npm run internet:package` to create `dist/vivent-internet.tar.gz` and its SHA-256 checksum. Upload the archive to a fresh application directory on the server and extract it there. The archive uses an explicit file allowlist and excludes secrets, databases, recordings, dependencies, test output and the Android installer. Alternatively, copy the repository without `.env*`, local dependencies, recordings or test output. Use the repository's Dockerfile to build. Do not copy local demo credentials.

```bash
node scripts/prepare-internet.js stream.example.com PUBLIC_IPV4 SERVER_INTERFACE_IPV4 admin@example.com
npm run internet:up
```

`SERVER_INTERFACE_IPV4` is the address actually assigned to the server's interface. On cloud NAT it can differ from the public IP. The preparation command writes a new, mode-600 `.env.internet`, refuses to overwrite an existing file, and generates independent secrets. Keep this file and volume backups secure. Docker and Node are required on the server. The compose network uses `172.29.10.0/24`; ensure it does not overlap existing networks.

Caddy obtains and renews a certificate. Coturn waits for that certificate, provides TLS with it, and restarts on renewal. Allow a brief reconnect if a certificate renewal restarts the relay. TLS and media URLs use the public domain. The SDP also includes the fixed private SRS address, reachable through the colocated TURN relay, to avoid NAT hairpin failures. Only that SRS address and the server public/interface addresses are allowed relay destinations. Public host signup is disabled.

Create the initial super administrator by piping JSON containing `name`, `email`, and a unique `password` (12–128 characters) to:

```bash
docker compose --env-file .env.internet -f docker-compose.internet.yml exec -T api node scripts/create-admin.js
```

Supply the JSON through standard input, not shell history or a committed file. Sign in at `https://YOUR_DOMAIN/admin`, create test host accounts, then sign in at `/`. Create an event, generate one camera link for each phone, start the event, and start each camera. Share the viewer link separately. Android users can paste the full invitation into Connect another camera; iPhone and laptop users can open the HTTPS invitation in the browser. The Android APK download is available only if a build has been placed in the mounted APK directory; browser testing requires no installation.

## Acceptance before sharing broadly

1. Confirm HTTPS and `/health`, sign in as admin, create a host and verify host/admin isolation.
2. Confirm public requests to `/hooks/srs/on_publish` and `/rtc/v1/publish/` return 404.
3. Connect one phone on Wi-Fi and another on cellular data. Verify both previews and device status in the host studio.
4. Switch program cameras; enable/disable the viewer grid and check audio and playback.
5. Force relay in the automated media test and confirm TURN TCP works. Also validate TURN TLS with a real browser on an external network.
6. Stop one camera and verify program fallback, then revoke it and confirm it cannot reconnect. Test loss/recovery of a mobile connection.
7. End the event and verify recordings and authenticated downloads.
8. Reboot the deployment and confirm saved accounts/events remain. Take PostgreSQL and recording-volume backups before real use; restore-test them independently.

For automated media acceptance, provision a disposable host and set `MEDIA_HOST_EMAIL`, `MEDIA_HOST_PASSWORD`, and `LIVE_MEDIA_URL=https://YOUR_DOMAIN`. Run `npm run media:e2e`; repeat with `FORCE_RELAY=true` to require a relay candidate. The test sends two real synthetic camera streams, checks the grid/program playback and recordings, and ends its event. Revoke the test host afterward.

## Status

Deployment files and local acceptance do not constitute a public deployment. The actual server, DNS, HTTPS issuance and external-network tests must be completed before a public test URL can be delivered. Internet capacity and concurrent-device limits depend on the chosen server and must be measured there.

Configuration references: [Caddy automatic HTTPS](https://caddyserver.com/docs/automatic-https), [Caddy reverse proxy](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy), and [coturn options](https://github.com/coturn/coturn/wiki/turnserver).

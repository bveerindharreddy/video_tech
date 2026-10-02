# Free public testing environment

This profile uses Supabase Postgres for application data, LiveKit Cloud for video/audio, and a Render free web service plus free Key Value service. The existing app owns host/admin login and account management; it does not use Supabase Auth. The self-hosted SRS profile remains available.

## Account setup

1. Sign into Supabase, LiveKit Cloud, and Render. Choose free plans without adding a payment method.
2. Create a dedicated Supabase free project. Save its database password privately. In **Connect**, copy the **session pooler** PostgreSQL connection string (port 5432), which works over IPv4. Replace the password placeholder with its URL-encoded value. Do not use a browser anon key as a database credential.
3. Download the database SSL root certificate from Supabase database settings. Supply its PEM contents as `DATABASE_CA_CERT`. Keep `DATABASE_SSL=true`; do not disable certificate validation. Do not append an `sslmode` parameter that overrides the explicit TLS options.
4. Create a LiveKit Cloud project on the free Build plan. Copy its `wss://` project URL, API key, and API secret into the corresponding server environment variables. Never expose the secret in client builds.
5. Publish the reviewed application source to a connected Git repository, then create a Render Blueprint using `render.yaml`. It explicitly selects free plans. Supply the prompted database, LiveKit, and initial administrator values. Use a new strong administrator password (12–128 characters).
6. When `/health` is healthy, open the Render HTTPS URL and `/admin`. Sign in using `INITIAL_ADMIN_EMAIL` and `INITIAL_ADMIN_PASSWORD`. The first administrator is created once on an empty database; restarts do not reset existing administrators. Remove those two environment variables after successful sign-in.
7. Create host accounts from the admin dashboard. Public registration is disabled. Sign in as a host, create an event, issue a separate invitation to each phone, start the event, and start each camera. Share the viewer link. The host chooses the main camera; viewers can open the optional camera grid.

The Render profile trusts one ingress proxy hop for per-client rate limiting. Keep the application behind that ingress, and verify client IP handling when changing hosts or adding a proxy. Local and self-hosted profiles retain their explicit proxy configuration.

`RENDER_EXTERNAL_URL` supplies public invitation and viewer URLs automatically. Configure `PUBLIC_WEB_URL` when using a custom domain. Cameras require HTTPS and explicit camera/microphone permission. Keep mobile browsers awake and in the foreground.

## Security and persistence

Startup applies the schema and Supabase table restrictions in one transaction. App tables have RLS enabled and all table privileges revoked from Supabase's `anon` and `authenticated` roles. The backend connects as the database owner. Do not add permissive Data API policies to these tables. Password hashes, invitation hashes, and server credentials stay behind the application API.

Camera media tokens permit camera/microphone publication to exactly one event. Viewer media tokens permit subscription only. Token admission expires after 60 seconds; active connections continue until disconnected. Revocation and event ending remove media participants. LiveKit Cloud also revokes removed participants' old tokens. Never log media tokens or share camera invitations publicly.

Supabase retains accounts/events. Render's free Key Value cache may reset; cloud camera/viewer presence is obtained from LiveKit. Render's ephemeral filesystem is not recording storage. **Cloud recording is disabled in this profile**, including in the UI and API. RTMP/SRT encoders remain supported by the separate SRS profile, not this browser/mobile cloud profile.

## Testing limits and later production

Free Render services sleep after 15 minutes of inactivity and can take about a minute to wake. LiveKit's free Build plan has hard monthly quotas; check the dashboard before an event. Free tiers are for testing, not production availability guarantees. No paid service is selected by the Blueprint.

For production, move the web app and cache to suitable always-on plans, provision backups and monitoring, choose media quotas for expected concurrency, and configure persistent recording storage/egress before enabling recording. Database and media connections are environment-driven; host/event APIs and the UI remain the same.

## Repeatable local cloud-media acceptance test

Requires the existing local test Postgres and Redis, Chromium from Playwright, and Docker:

```sh
createdb vivent_cloud_test
docker run -d --name vivent-livekit-test -p 127.0.0.1:7880:7880 -p 127.0.0.1:7881:7881 -p 127.0.0.1:7882:7882/udp livekit/livekit-server:v1.9 --dev --bind 0.0.0.0 --node-ip 127.0.0.1
npm ci
npm --prefix web ci
npm run web:build
npm run cloud:e2e
docker stop vivent-livekit-test
docker rm vivent-livekit-test
```

This test uses two real browser WebRTC connections with synthetic camera/microphone input, decodes received video, switches the program, shows the grid, revokes a device, and ends the event. A public cross-network physical-device test is still required after deployment.

Official service references: [Supabase connections](https://supabase.com/docs/guides/database/connecting-to-postgres), [LiveKit limits](https://docs.livekit.io/deploy/admin/quotas-and-limits/), [Render free services](https://render.com/docs/free).

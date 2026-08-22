# CDN, TLS, and Network Hardening

The origin serves HLS on port 8080. Do not point viewers at it directly beyond
a pilot — a single origin cannot absorb a celebration's join spike.

## 1. Bunny CDN pull zone

1. Create a Pull Zone with **Origin URL** `http://<origin-host>:8080`.
2. Enable **Origin Shield** in the region nearest the server. This collapses
   many edge requests for the same segment into one origin fetch, which is what
   keeps origin egress flat as viewership grows.
3. Caching rules — HLS breaks if these are wrong:

   | Path | Cache behaviour |
   | --- | --- |
   | `*.m3u8` | Cache 1–2s. The playlist changes every segment. |
   | `*.ts` | Cache 1 year. Segments are immutable once written. |

   Set **Query String Sort** on and **Ignore Query Strings** *off* — the token
   lives in the query string.
4. Enable CORS headers on the zone; browsers refuse cross-origin HLS otherwise.

## 2. Token authentication

Turn on **Token Authentication** in the pull zone and copy the security key into
`BUNNY_TOKEN_KEY`. The control plane then signs every playback URL it hands out:

```
token = base64url( sha256( securityKey + path + expires ) )
```

Signed URLs are minted per join and expire after `BUNNY_TOKEN_TTL` (default one
hour). Players refresh them through `GET /api/v1/events/<id>/playback` without
rejoining, which is what keeps a long celebration from cutting off mid-stream.

With `BUNNY_TOKEN_KEY` empty the control plane serves unsigned origin URLs —
correct for local development, wrong for production.

Add these edge rules once tokens are live:

- Block requests missing a `token` parameter.
- Rate-limit per IP (Bunny's default 100 req/s is generous for HLS).
- Restrict by referrer only as defence in depth; referrers are trivially forged.

## 3. TLS

Terminate TLS at a reverse proxy in front of the API and the origin. Caddy does
ACME automatically:

```
api.example.com {
    reverse_proxy 127.0.0.1:3000
}

origin.example.com {
    reverse_proxy 127.0.0.1:8080
}
```

For RTMPS, terminate TLS on 443 and proxy to SRS on 1935 — `stream` blocks in
nginx or `layer4` in Caddy both work. SRT is DTLS-encrypted in transit already;
set a passphrase on the encoder for production events.

Then set `DELIVERY_SCHEME=https` and point `CDN_HOST` at the pull zone hostname.

## 4. Firewall

| Port | Exposure |
| --- | --- |
| 1935 / 443 (RTMPS) | Public — publishers connect from anywhere |
| 10080/udp (SRT) | Public |
| 8080 (HLS origin) | **CDN edge IPs only** once the pull zone is live |
| 8000/udp (WebRTC) | Public, only if sub-second playback is enabled |
| 1985 (SRS API) | **Localhost / Docker network only** — it can kick any client |
| 3000 (control plane) | Behind the TLS proxy |
| 5432, 6379 | Never public |

The `/hooks/srs/*` routes trust their caller. They must only be reachable from
the media server; on a single host, keep them on the Docker network as the
compose file does. If SRS runs on a separate machine, firewall the hook path to
that machine's address.

## 5. Secrets

`NODE_ENV=production` refuses to boot while `JWT_SECRET`, `ADMIN_TOKEN`, or
`BOOTSTRAP_PUBLISHER_API_KEY` still hold their `dev-only-` defaults. Generate
each with `openssl rand -hex 32`.

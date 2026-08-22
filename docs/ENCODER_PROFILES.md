# Universal Encoder Profiles

Every camera class publishes to the **same** `live/<EventID>` stream. The Event
ID minted when the invitation was created is what carries the broadcast, so
nothing downstream changes when the host swaps a phone for a switcher.

Fetch credentials for an event:

```bash
curl -H "Authorization: Bearer $PUBLISHER_JWT" \
  http://localhost:3000/api/v1/events/EV-XXXXXX-XXXXXXXX/credentials
```

The response carries three ready-made forms:

| Field | Use it for |
| --- | --- |
| `ingest.rtmp.url` + `ingest.rtmp.streamKey` | Encoders with separate server/key fields (OBS, ATEM, YOLOBox) |
| `ingest.rtmp.combined` | Encoders with one URL field (GoPro, some IP cameras) |
| `ingest.srt.url` | Bonded/cellular uplinks and lossy networks |

The stream key is `EV-XXXXXX-XXXXXXXX?key=sk_...`. The `?key=` portion is what
the media server hands to the control plane's `on_publish` hook — a wrong or
missing key is rejected before a single frame is accepted.

---

## Recommended encode settings

Applies to every profile below. The origin does not transcode, so publishers
send what viewers receive.

| Setting | Value |
| --- | --- |
| Codec | H.264 High profile (AAC audio, 128 kbps, 48 kHz stereo) |
| Resolution / FPS | 1920×1080 @ 30fps (720p30 on cellular) |
| Bitrate | 4500 kbps (2500 kbps on cellular) |
| Keyframe interval | **2 seconds, fixed** — HLS segments cannot be cut without it |
| Rate control | CBR |
| B-frames | 0–2 (0 for lowest latency) |

A keyframe interval other than 2s is the single most common cause of "the
stream is live but playback stalls."

---

## OBS Studio / Streamlabs (DSLR, mirrorless, cinema cameras via capture card)

`Settings → Stream → Service: Custom`

- **Server:** `ingest.rtmp.url`
- **Stream Key:** `ingest.rtmp.streamKey`

`Settings → Output → Output Mode: Advanced`, then apply the encode settings
above. Set `Keyframe Interval` to `2`.

For SRT instead, set Server to the full `ingest.srt.url` and leave the key blank.

## Blackmagic ATEM Mini Pro / Extreme

`ATEM Software Control → Output → Stream`

1. Edit `Streaming.xml` on the control machine to add a Vivent service, or pick
   any RTMP service and override the fields.
2. **URL:** `ingest.rtmp.url`
3. **Key:** `ingest.rtmp.streamKey`

The ATEM's built-in encoder does not expose keyframe interval; its default is
2s, which is correct. Use the `1080p HQ` preset.

## YOLOBox / YOLOBox Pro / Ultra

`Stream → Add Platform → Custom RTMP`

- **RTMP URL:** `ingest.rtmp.url`
- **Stream Name/Key:** `ingest.rtmp.streamKey`

YOLOBox supports SRT caller mode: paste `ingest.srt.url` verbatim, including the
`streamid` query parameter. Prefer SRT when bonding cellular modems — it
recovers from packet loss that would drop an RTMP session.

## GoPro (HERO 9 and newer) and action cameras

GoPro's live-stream setup accepts a single URL. Use `ingest.rtmp.combined`:

```
rtmp://<host>:1935/live/EV-XXXXXX-XXXXXXXX?key=sk_...
```

Set the GoPro to 1080p and "Auto" bitrate. The camera streams over Wi-Fi only,
so pair it to a phone hotspot with a stable uplink.

## Teradek / bonded cellular encoders

Use SRT caller mode against `ingest.srt.url`. The server advertises 120 ms
latency; raise the encoder's latency to 4× measured RTT on poor networks. Keep
`maxbw` at the encoder default unless the uplink is metered.

## Mobile app (iOS / Android native publishing)

The app already owns the invitation flow. To publish:

1. `POST /api/v1/auth/token` with the app's provisioned API key → publisher JWT.
2. `POST /api/v1/events` at invitation creation → store the returned `eventId`.
3. On "Start Event": `POST /api/v1/events/<id>/start` → returns `ingest`.
4. Feed `ingest.rtmp.combined` to the platform RTMP publisher:
   - **iOS:** [HaishinKit.swift](https://github.com/shogo4405/HaishinKit.swift) — `RTMPConnection.connect(url)` then `RTMPStream.publish(streamKey)`.
   - **Android:** [RootEncoder](https://github.com/pedroSG94/RootEncoder) — `RtmpCamera2.setAuthorization` not needed; pass the combined URL to `prepareVideo`/`startStream`.
5. On stop: `POST /api/v1/events/<id>/end`.

Use `rtmps://` in production. RTMP over cleartext exposes the stream key.

---

## Verifying a profile without hardware

```bash
ffmpeg -re -f lavfi -i testsrc2=size=1280x720:rate=30 \
       -f lavfi -i sine=frequency=440 \
       -c:v libx264 -preset veryfast -b:v 2500k -g 60 -keyint_min 60 \
       -c:a aac -b:a 128k \
       -f flv "rtmp://localhost:1935/live/EV-XXXXXX-XXXXXXXX?key=sk_..."
```

`-g 60` at 30fps is the required 2-second keyframe interval. Watch the result at
`http://localhost:3000/watch.html?event=EV-XXXXXX-XXXXXXXX`.

# Load Testing & Capacity

The origin does not transcode, so ingest cost is close to linear in stream count
and playback cost is close to linear in egress. The numbers that matter:

| Question | How to answer it |
| --- | --- |
| How many simultaneous events can one server ingest? | `scripts/loadtest.sh publish` |
| How many viewers can the origin serve unaided? | `scripts/loadtest.sh play` |
| Where does latency start climbing? | Watch `hls_fragment` × `hls_window` and RTT |

## Synthetic publishers

`scripts/loadtest.sh publish 10` creates ten events through the API and pushes a
synthetic 720p30 feed into each with FFmpeg:

```bash
export API_URL=http://localhost:3000
export PUBLISHER_API_KEY=dev-only-publisher-api-key
./scripts/loadtest.sh publish 10
```

Each publisher runs `testsrc2` at 2500 kbps with a 2-second keyframe interval —
the same profile the encoder guide specifies, so results transfer to real
hardware. Stop with Ctrl-C; the script cleans up its FFmpeg processes.

While it runs, watch:

- `docker stats srs` — CPU per stream. SRS is single-threaded per connection;
  saturation shows up as one core pinned, not as high average load.
- `docker compose logs -f api` — every `on_publish` denial is logged.
- The dashboard at `/` — live count should match the number you launched.

## Synthetic viewers

`scripts/loadtest.sh play 50 EV-XXXXXX-XXXXXXXX` joins the event 50 times
through the API and pulls the HLS playlist on a loop. This measures the origin
and the control plane, not the CDN — real viewer scale is a CDN question, and
Bunny absorbs it once the pull zone is live.

## What to record

For each run, capture: stream count, CPU per core, memory, origin egress in
Mbps, playlist response time p50/p99, and any `on_publish` failures. Establish
the saturation point on the target hardware **before** the pilot, then set the
production cap at 70% of it.

## Interpreting latency

End-to-end HLS latency is roughly `hls_fragment × 3` plus CDN and player buffer
— about 8–10 seconds with the shipped `hls_fragment 2`. Dropping to 1-second
fragments trades roughly half that latency for a higher request rate at the
edge. WebRTC output (port 8000) is sub-second and is the right tool when the
celebration is interactive; it does not benefit from CDN caching.

## Pilot cutover checklist

1. Run both load profiles at 1.5× expected peak; confirm no denials.
2. Verify token authentication rejects an unsigned playlist URL.
3. Terminate a live test event from the dashboard; confirm the encoder drops.
4. Pull a post-event report and reconcile viewer counts against the dashboard.
5. Kill the API container mid-stream: ingest should continue, and the event
   should still be live once the API returns. Confirm this before cutover.
6. Move DNS a percentage at a time; keep the legacy path warm until a full
   celebration has run end-to-end on the new stack.

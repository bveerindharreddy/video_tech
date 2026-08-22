#!/usr/bin/env bash
# Synthetic load generator for the Vivent streaming stack.
#
#   ./scripts/loadtest.sh publish [count]
#   ./scripts/loadtest.sh play [count] <EVENT_ID>
#
# Requires ffmpeg and node on PATH. Ctrl-C cleans up child processes.
set -euo pipefail

API_URL="${API_URL:-http://localhost:3000}"
PUBLISHER_API_KEY="${PUBLISHER_API_KEY:-dev-only-publisher-api-key}"
BITRATE="${BITRATE:-2500k}"
FPS="${FPS:-30}"
SIZE="${SIZE:-1280x720}"

pids=()
cleanup() {
  echo
  echo "[loadtest] stopping ${#pids[@]} worker(s)"
  for pid in "${pids[@]:-}"; do kill "$pid" 2>/dev/null || true; done
  wait 2>/dev/null || true
}
trap cleanup EXIT INT TERM

# Reads a top-level or dotted field out of a JSON document on stdin.
json_field() {
  node -e '
    let raw = "";
    process.stdin.on("data", (chunk) => { raw += chunk; });
    process.stdin.on("end", () => {
      const value = process.argv[1].split(".").reduce((acc, key) => acc?.[key], JSON.parse(raw));
      if (value === undefined) { console.error("missing field: " + process.argv[1]); process.exit(1); }
      process.stdout.write(String(value));
    });
  ' "$1"
}

get_token() {
  curl -sS -X POST "$API_URL/api/v1/auth/token" \
    -H 'Content-Type: application/json' \
    -d "{\"apiKey\":\"$PUBLISHER_API_KEY\"}" | json_field token
}

publish_load() {
  local count="${1:-5}"
  local token
  token="$(get_token)"
  echo "[loadtest] publishing $count synthetic streams at $SIZE@${FPS} $BITRATE"

  for index in $(seq 1 "$count"); do
    local created ingest event_id
    created="$(curl -sS -X POST "$API_URL/api/v1/events" \
      -H 'Content-Type: application/json' \
      -H "Authorization: Bearer $token" \
      -d "{\"title\":\"Load test $index\",\"hostName\":\"loadtest\"}")"

    event_id="$(printf '%s' "$created" | json_field eventId)"
    ingest="$(printf '%s' "$created" | json_field ingest.rtmp.combined)"

    curl -sS -X POST "$API_URL/api/v1/events/$event_id/start" \
      -H "Authorization: Bearer $token" > /dev/null

    # -g == 2 * fps keeps the 2-second keyframe interval HLS segmentation needs.
    ffmpeg -hide_banner -loglevel error -re \
      -f lavfi -i "testsrc2=size=$SIZE:rate=$FPS" \
      -f lavfi -i "sine=frequency=440" \
      -c:v libx264 -preset veryfast -b:v "$BITRATE" -g "$((FPS * 2))" -keyint_min "$((FPS * 2))" \
      -c:a aac -b:a 128k -shortest \
      -f flv "$ingest" &

    pids+=($!)
    echo "  [$index/$count] $event_id"
  done

  echo "[loadtest] running. Watch the dashboard at $API_URL/ — Ctrl-C to stop."
  wait
}

play_load() {
  local count="${1:-10}"
  local event_id="${2:-}"
  [ -n "$event_id" ] || { echo "usage: $0 play <count> <EVENT_ID>" >&2; exit 1; }

  echo "[loadtest] joining $event_id with $count synthetic viewers"

  for index in $(seq 1 "$count"); do
    (
      joined="$(curl -sS -X POST "$API_URL/api/v1/events/$event_id/join" \
        -H 'Content-Type: application/json' -d '{}')"
      viewer_id="$(printf '%s' "$joined" | json_field viewerId)"
      playlist="$(printf '%s' "$joined" | json_field playback.hls)"

      # Pull the playlist on the segment cadence, as a real player would.
      while true; do
        curl -sS -o /dev/null "$playlist" || true
        sleep 2
      done
    ) &
    pids+=($!)
  done

  echo "[loadtest] running. Ctrl-C to stop."
  wait
}

case "${1:-}" in
  publish) shift; publish_load "${1:-5}" ;;
  play)    shift; play_load "${1:-10}" "${2:-}" ;;
  *) echo "usage: $0 {publish [count] | play [count] <EVENT_ID>}" >&2; exit 1 ;;
esac

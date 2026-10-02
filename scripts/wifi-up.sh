#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
LAN_ADDRESS="${VIVENT_LAN_IP:-}"
if [ -z "$LAN_ADDRESS" ]; then
  if command -v ipconfig >/dev/null 2>&1; then LAN_ADDRESS="$(ipconfig getifaddr en0 || true)"; fi
fi
if [ -z "$LAN_ADDRESS" ]; then
  echo 'Set VIVENT_LAN_IP to this computer’s Wi-Fi IPv4 address.' >&2
  exit 1
fi
export PUBLIC_HOST="$LAN_ADDRESS"
export PUBLIC_WEB_URL="http://$LAN_ADDRESS:3000"
export WEBRTC_CANDIDATE_IP="$LAN_ADDRESS"
docker compose -f docker-compose.yml -f docker-compose.wifi.yml up -d --build --wait --wait-timeout 180
printf '\nVivent Studio: %s\nAndroid installer: %s/downloads/app-release.apk\n' "$PUBLIC_WEB_URL" "$PUBLIC_WEB_URL"

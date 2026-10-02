#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
if [ "$(uname -s)" != Linux ]; then
  echo 'Run this deployment on the public Linux server. Use wifi:up for the local Mac build.' >&2
  exit 1
fi
if [ ! -f .env.internet ]; then
  echo 'First run node scripts/prepare-internet.js DOMAIN PUBLIC_IP SERVER_INTERFACE_IP TLS_EMAIL' >&2
  exit 1
fi
docker compose --env-file .env.internet -f docker-compose.internet.yml config --quiet
docker compose --env-file .env.internet -f docker-compose.internet.yml up -d --build --wait --wait-timeout 180
PUBLIC_ENDPOINT="$(awk -F= '$1 == "PUBLIC_DOMAIN" {print $2}' .env.internet)"
echo "Waiting for trusted HTTPS at https://$PUBLIC_ENDPOINT/health"
curl --fail --silent --show-error --retry 12 --retry-delay 5 --retry-all-errors --connect-timeout 5 --max-time 15 "https://$PUBLIC_ENDPOINT/health"
printf '\nStudio: https://%s/\nSuper admin: https://%s/admin\n' "$PUBLIC_ENDPOINT" "$PUBLIC_ENDPOINT"

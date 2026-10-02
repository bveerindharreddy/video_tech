#!/bin/sh
set -eu
# Caddy owns certificate renewal. Reload coturn when the certificate changes.
# The volume is read-only here; private keys are never sent to app clients.
find_certificate() {
  find /certificates/caddy/certificates -type f -name "$PUBLIC_DOMAIN.crt" 2>/dev/null | head -n 1
}
stop_turn() { if [ -n "${turn_pid:-}" ]; then kill "$turn_pid" 2>/dev/null || true; wait "$turn_pid" 2>/dev/null || true; fi; }
trap 'stop_turn; exit 0' TERM INT
while :; do
  cert="$(find_certificate)"
  if [ -n "$cert" ] && [ -s "${cert%.crt}.key" ]; then break; fi
  echo 'Waiting for the HTTPS certificate before starting TURN TLS...'
  sleep 10 & wait $!
done
umask 077
cat > /tmp/turnserver.conf <<CONFIG
listening-port=3478
tls-listening-port=5349
listening-ip=0.0.0.0
relay-ip=${TURN_RELAY_IP}
external-ip=${PUBLIC_IP}/${TURN_RELAY_IP}
realm=${PUBLIC_DOMAIN}
fingerprint
use-auth-secret
static-auth-secret=${TURN_SHARED_SECRET}
cert=${cert}
pkey=${cert%.crt}.key
no-cli
no-multicast-peers
no-tlsv1
no-tlsv1_1
no-dtls
no-tcp-relay
min-port=49160
max-port=49259
user-quota=8
total-quota=200
max-bps=1000000
stale-nonce=600
log-file=stdout
simple-log
denied-peer-ip=0.0.0.0-255.255.255.255
denied-peer-ip=::-ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff
allowed-peer-ip=${PUBLIC_IP}
allowed-peer-ip=${TURN_RELAY_IP}
allowed-peer-ip=172.29.10.20
CONFIG
while :; do
  signature="$(cksum "$cert")"
  turnserver -c /tmp/turnserver.conf & turn_pid=$!
  while kill -0 "$turn_pid" 2>/dev/null; do
    sleep 30 & wait $!
    if [ "$(cksum "$cert")" != "$signature" ]; then stop_turn; break; fi
  done
  wait "$turn_pid" 2>/dev/null || true
  sleep 2 & wait $!
done

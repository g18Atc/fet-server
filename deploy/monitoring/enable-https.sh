#!/usr/bin/env bash
set -Eeuo pipefail
root=/opt/monitoring/uptime-kuma
[[ -f "$root/.initialized" ]] || { echo 'Create the admin account and run seed-monitors.sh first' >&2; exit 1; }
addresses=$(getent ahostsv4 group18atc-monitor.duckdns.org | awk '{print $1}' | sort -u)
[[ $addresses == 161.97.151.84 ]] || {
  echo 'Point group18atc-monitor.duckdns.org to 161.97.151.84 before enabling HTTPS' >&2
  exit 1
}
cd /root/ode_platform/de_solver
dc() {
  docker compose --env-file .env -p de_solver \
    -f docker-compose.yml -f docker-compose.woodpecker.yml \
    -f /opt/fet/shared/ode-compose.fet.yaml \
    -f "$root/compose.caddy.yaml" "$@"
}
dc config --quiet
# Validate the complete mounted configuration before replacing the gateway.
dc run --rm --no-deps caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
dc up -d --no-deps caddy
echo 'Allow time for certificate issuance, then open:'
echo 'https://group18atc-monitor.duckdns.org'
echo 'Use all four Compose files for future ODE Caddy maintenance (see docs/uptime-kuma.md).'

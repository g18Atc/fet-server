#!/usr/bin/env bash
# Run in PuTTY. Installs an independent stack; does not modify the ODE gateway.
set -Eeuo pipefail
[[ $EUID -eq 0 ]] || { echo 'Run as root' >&2; exit 1; }
bundle=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
target=/opt/monitoring/uptime-kuma
docker network inspect fet_ingress >/dev/null
install -d -m 0750 "$target"
for name in compose.yaml compose.caddy.yaml kuma.Caddyfile monitors.json seed-monitors.cjs seed-monitors.sh enable-https.sh backup.sh; do
  if [[ -f "$target/$name" ]] && ! cmp -s "$bundle/$name" "$target/$name"; then
    cp -p "$target/$name" "$target/$name.previous-$(date -u +%Y%m%dT%H%M%SZ)"
  fi
  if [[ $(realpath -m "$bundle/$name") != "$target/$name" ]]; then
    install -m 0644 "$bundle/$name" "$target/$name"
  fi
done
cd "$target"
docker compose -p vps-monitoring config --quiet
docker compose -p vps-monitoring pull uptime-kuma
docker compose -p vps-monitoring up -d --wait --wait-timeout 300 uptime-kuma
echo 'Kuma is ready at 127.0.0.1:3102 through your PuTTY tunnel.'
echo 'Create the administrator account, then run:'
echo 'bash /opt/monitoring/uptime-kuma/seed-monitors.sh'
echo 'bash /opt/monitoring/uptime-kuma/enable-https.sh'

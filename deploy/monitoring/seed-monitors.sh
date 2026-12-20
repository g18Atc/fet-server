#!/usr/bin/env bash
set -Eeuo pipefail
set +x
cd /opt/monitoring/uptime-kuma
read -r -p 'Kuma admin username: ' kuma_user
read -r -s -p 'Kuma admin password: ' kuma_password
printf '\n'
read -r -p 'Current 2FA code (blank if disabled): ' kuma_token
trap 'unset kuma_user kuma_password kuma_token' EXIT
printf '%s\n%s\n%s\n' "$kuma_user" "$kuma_password" "$kuma_token" |
  docker compose -p vps-monitoring exec -T uptime-kuma node /config/seed-monitors.cjs
touch .initialized
chmod 600 .initialized

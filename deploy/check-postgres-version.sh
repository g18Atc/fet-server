#!/usr/bin/env bash
# Compose project fet only. Never replace an existing older cluster implicitly.
set -Eeuo pipefail
root=${VPS_PROJECT_DIR:-/opt/fet}
container=$(docker compose --env-file "$root/shared/.env.vps" -p fet ps -a -q postgres)
if [[ -n $container ]]; then
  image=$(docker inspect -f '{{.Config.Image}}' "$container")
  case "$image" in
    postgres:18|postgres:18.*|postgres:18-*) ;;
    *) echo "Existing FET database uses $image. Preserve/back up its volume before provisioning PostgreSQL 18; automatic replacement refused." >&2; exit 1 ;;
  esac
fi

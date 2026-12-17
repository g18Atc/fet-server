#!/usr/bin/env bash
# Run in the FET checkout on the VPS. No source database or dump required.
set -Eeuo pipefail
umask 077
repository=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)
cd "$repository"
root=${VPS_PROJECT_DIR:-/opt/fet}
env_file="$root/shared/.env.vps"
command -v docker >/dev/null
command -v openssl >/dev/null
docker compose version >/dev/null
mkdir -p "$root/shared" "$root/frontend"
existing=$(docker ps -a --filter label=com.docker.compose.project=fet \
  --filter label=com.docker.compose.service=postgres --format '{{.ID}}')
if [[ ! -f $env_file ]]; then
  [[ -z $existing ]] || { echo 'Existing FET PostgreSQL found: restore its shared/.env.vps first so its passwords are preserved.' >&2; exit 1; }
  {
    printf 'POSTGRES_PASSWORD=%s\n' "$(openssl rand -hex 32)"
    printf 'REDIS_PASSWORD=%s\n' "$(openssl rand -hex 32)"
    printf 'JWT_SECRET=%s\n' "$(openssl rand -hex 32)"
    printf '%s\n' 'CORS_ORIGINS=https://group18atc.duckdns.org' 'AUTH_COOKIE_SAMESITE=lax' \
      'WORKER_REPLICAS=1' 'WORKER_CONCURRENCY=1' 'FET_HTTP_PORT=3100' 'FET_WEB_PORT=3101' \
      "FET_FRONTEND_DIR=$root/frontend" 'FET_SITE_ADDRESS=group18atc.duckdns.org' \
      'COMPOSE_PROFILES=' 'FET_PROXY_NETWORK=fet_ingress'
  } > "$env_file"
else
  # Fill unset first-install secrets, preserving every nonempty configured value.
  for key in POSTGRES_PASSWORD REDIS_PASSWORD JWT_SECRET; do
    value=$(sed -n "s/^$key=//p" "$env_file" | tr -d '\r')
    if [[ -z $value ]]; then
      [[ -z $existing ]] || { echo "$key is empty but FET PostgreSQL already exists; supply its existing settings first." >&2; exit 1; }
      sed -i "/^$key=/d" "$env_file"
      printf '%s=%s\n' "$key" "$(openssl rand -hex 32)" >> "$env_file"
    fi
  done
fi
chmod 600 "$env_file"
export FET_IMAGE_TAG
FET_IMAGE_TAG=$(git rev-parse HEAD)
dc() { docker compose --env-file "$env_file" -p fet -f "$repository/compose.yaml" "$@"; }
dc config --quiet
# --no-recreate reuses an existing FET database container, including PostgreSQL 17.
# ODE's database belongs to a different Compose project and is never selected.
dc up -d --no-recreate --wait --wait-timeout 120 postgres redis
dc build api
dc run --rm --no-deps migrate
dc run --rm --no-deps \
  -v "$repository/scripts/seed-test-fixtures.js:/app/scripts/seed-test-fixtures.js:ro" \
  -v "$repository/docs/AUTH_TEST_CREDENTIALS.md:/app/docs/AUTH_TEST_CREDENTIALS.md:ro" \
  migrate node scripts/seed-test-fixtures.js --initialize-vps-test-db
echo 'FET database created and test accounts/projects seeded and verified.'
echo 'Configuration: shared/.env.vps under the FET deployment root. Existing nonempty secrets were retained.'
if [[ ${1:-} == --start ]]; then
  network=$(sed -n 's/^FET_PROXY_NETWORK=//p' "$env_file" | tr -d '\r')
  files=(-f "$repository/compose.yaml")
  if [[ -n $network ]]; then
    docker network inspect "$network" >/dev/null 2>&1 || docker network create "$network" >/dev/null
    files+=(-f "$repository/deploy/compose.proxy.yaml")
  fi
  replicas=$(sed -n 's/^WORKER_REPLICAS=//p' "$env_file" | tr -d '\r')
  replicas=${replicas:-1}
  [[ $replicas =~ ^[1-9][0-9]*$ ]] || { echo 'Invalid WORKER_REPLICAS' >&2; exit 1; }
  docker compose --env-file "$env_file" -p fet "${files[@]}" \
    up -d --no-deps --wait --wait-timeout 180 --scale "worker=$replicas" api worker web
  dc ps
  echo 'API, workers and web gateway started. Existing ODE Caddy routing and a published frontend build are needed for the public URLs.'
fi

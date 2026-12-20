#!/usr/bin/env bash
# Destructive cleanup is limited to a disposable CI stack named fet.
set -Eeuo pipefail
[[ ${CI:-} == true ]] || { echo 'Run only in a disposable CI environment' >&2; exit 1; }
[[ ! -e .env.vps ]] || { echo 'Refusing to overwrite an existing VPS environment file' >&2; exit 1; }
umask 077
{
  printf 'POSTGRES_PASSWORD=%s\n' "$(openssl rand -hex 32)"
  printf 'REDIS_PASSWORD=%s\n' "$(openssl rand -hex 32)"
  printf 'JWT_SECRET=%s\n' "$(openssl rand -hex 32)"
  printf '%s\n' 'FET_SITE_ADDRESS=:80' 'FET_EDGE_HTTP_PORT=8080' 'FET_EDGE_HTTPS_PORT=8443' 'COMPOSE_PROFILES=edge'
  printf 'FET_FRONTEND_DIR=%s/.deploy/frontend\n' "$PWD"
} > .env.vps
mkdir -p .deploy/frontend/current/assets
mkdir -p .deploy/frontend/current/api/docs
printf '%s\n' '<!doctype html><html><body>FET frontend smoke</body></html>' > .deploy/frontend/current/index.html
printf '%s\n' 'console.log("FET asset smoke");' > .deploy/frontend/current/assets/smoke.js
printf '%s\n' '<!doctype html><html><body>FET Swagger docs smoke</body></html>' > .deploy/frontend/current/api/docs/index.html
dc() { docker compose --env-file .env.vps -p fet "$@"; }
cleanup() {
  result=$?
  if (( result != 0 )); then dc logs --no-color --tail=150 || true; fi
  docker rm -f fet-cancel-smoke >/dev/null 2>&1 || true
  dc down -v --remove-orphans
  exit "$result"
}
trap cleanup EXIT
chmod +x deploy/fixtures/waiting-solver.js
dc config --quiet
dc up -d --build --wait --wait-timeout 240 --scale worker=2
dc exec -T caddy caddy validate --config /etc/caddy/Caddyfile
dc exec -T web caddy validate --config /etc/caddy/Caddyfile
# Run Node through Docker so the host only needs Docker/Compose/Git/Bash.
docker run --rm --network host -v "$PWD:$PWD" -w "$PWD" \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -e FET_SMOKE_ALLOW_WRITE=yes docker:28-cli sh -ec \
  'apk add --no-cache nodejs && node deploy/smoke.mjs'

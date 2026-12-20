#!/usr/bin/env bash
# Run from an extracted release on the VPS: bash deploy/deploy.sh COMMIT_SHA
set -Eeuo pipefail
umask 077
revision=${1:?Pass the full Git commit SHA}
[[ $revision =~ ^[a-f0-9]{40}$ ]] || { echo 'Invalid commit SHA' >&2; exit 1; }
root=${VPS_PROJECT_DIR:-/opt/fet}
root=$(realpath -m -- "$root")
release="$root/releases/$revision"
[[ $(pwd -P) == "$release" ]] || { echo "Run from $release" >&2; exit 1; }
[[ -f "$root/shared/.env.vps" ]] || { echo 'Configure shared/.env.vps first' >&2; exit 1; }
[[ -f "$root/shared/deploy-enabled" ]] || { echo 'Complete the data cutover before enabling deployment' >&2; exit 1; }
exec 9>"$root/deploy.lock"
flock -n 9 || { echo 'Another deployment is running' >&2; exit 1; }
export FET_IMAGE_TAG="$revision"
proxy_network=$(sed -n 's/^FET_PROXY_NETWORK=//p' "$root/shared/.env.vps" | tr -d '\r')
[[ -z $proxy_network || $proxy_network =~ ^[a-zA-Z0-9_.-]+$ ]] || { echo 'Invalid proxy network name' >&2; exit 1; }
dc_at() {
  local directory=$1
  shift
  local files=(-f "$directory/compose.yaml")
  if [[ -n $proxy_network ]]; then files+=(-f "$directory/deploy/compose.proxy.yaml"); fi
  docker compose --env-file "$root/shared/.env.vps" -p fet "${files[@]}" "$@"
}
dc() { dc_at "$release" "$@"; }
replicas=$(sed -n 's/^WORKER_REPLICAS=//p' "$root/shared/.env.vps" | tr -d '\r')
replicas=${replicas:-2}
[[ $replicas =~ ^[1-9][0-9]*$ ]] || { echo 'WORKER_REPLICAS must be positive' >&2; exit 1; }
profiles=$(sed -n 's/^COMPOSE_PROFILES=//p' "$root/shared/.env.vps" | tr -d '\r')
edge=false
case ",${COMPOSE_PROFILES:-$profiles}," in *,edge,*) edge=true ;; esac
dc config --quiet
bash deploy/check-postgres-version.sh
# Build before draining the current release. A build failure leaves it running.
dc build api
dc pull postgres redis
dc up -d --no-recreate --wait --wait-timeout 120 postgres redis
mkdir -p "$root/backups"
backup="$root/backups/pre-$revision-$(date -u +%Y%m%dT%H%M%SZ).dump"
old_release=$(readlink -f "$root/current" 2>/dev/null || true)
rollback() {
  result=$?
  trap - ERR
  echo "Deployment failed; database backup: $backup" >&2
  if [[ -n $old_release && $old_release != "$release" ]]; then
    echo 'Restoring the previous application release (schema is retained).' >&2
    FET_IMAGE_TAG=$(basename "$old_release") dc_at "$old_release" \
      up -d --no-deps --wait --wait-timeout 180 --scale "worker=$replicas" api worker web || true
    if $edge; then
      FET_IMAGE_TAG=$(basename "$old_release") dc_at "$old_release" \
        up -d --no-deps caddy || true
    fi
  fi
  exit "$result"
}
trap rollback ERR
# Stop HTTP admission and allow all native solver children to finish their jobs.
dc stop api worker
dc exec -T postgres pg_dump -U fet -d fet -Fc > "$backup"
[[ -s $backup ]]
dc up --no-deps --force-recreate --exit-code-from migrate migrate
dc up -d --no-deps --wait --wait-timeout 180 --scale "worker=$replicas" api worker
dc up -d --no-deps --wait --wait-timeout 90 web
if $edge; then dc up -d --no-deps --wait --wait-timeout 60 caddy; fi
dc exec -T api node -e "fetch('http://127.0.0.1:3000/health/ready').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
ln -sfn "$release" "$root/current.next"
mv -Tf "$root/current.next" "$root/current"
trap - ERR
echo "Deployed $revision with $replicas worker(s)."

#!/usr/bin/env bash
# Run from an extracted release on the VPS: bash deploy/deploy.sh COMMIT_SHA
set -Eeuo pipefail
umask 077
revision=${1:?Pass the full Git commit SHA}
[[ $revision =~ ^[a-f0-9]{40}$ ]] || { echo 'Invalid commit SHA' >&2; exit 1; }
root=/opt/fet
release="$root/releases/$revision"
[[ $(pwd -P) == "$release" ]] || { echo "Run from $release" >&2; exit 1; }
[[ -f "$root/shared/.env.vps" ]] || { echo 'Configure shared/.env.vps first' >&2; exit 1; }
[[ -f "$root/shared/deploy-enabled" ]] || { echo 'Complete the data cutover before enabling deployment' >&2; exit 1; }
exec 9>"$root/deploy.lock"
flock -n 9 || { echo 'Another deployment is running' >&2; exit 1; }
export FET_IMAGE_TAG="$revision"
dc() { docker compose --env-file "$root/shared/.env.vps" -p fet -f "$release/compose.yaml" "$@"; }
replicas=$(sed -n 's/^WORKER_REPLICAS=//p' "$root/shared/.env.vps" | tr -d '\r')
replicas=${replicas:-2}
[[ $replicas =~ ^[1-9][0-9]*$ ]] || { echo 'WORKER_REPLICAS must be positive' >&2; exit 1; }
dc config --quiet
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
    FET_IMAGE_TAG=$(basename "$old_release") docker compose \
      --env-file "$root/shared/.env.vps" -p fet -f "$old_release/compose.yaml" \
      up -d --wait --wait-timeout 180 --scale "worker=$replicas" || true
  fi
  exit "$result"
}
trap rollback ERR
# Stop HTTP admission and allow all native solver children to finish their jobs.
dc stop api worker
dc exec -T postgres pg_dump -U fet -d fet -Fc > "$backup"
test -s "$backup"
dc up --no-deps --force-recreate --exit-code-from migrate migrate
dc up -d --wait --wait-timeout 180 --scale "worker=$replicas"
dc exec -T api node -e "fetch('http://127.0.0.1:3000/health/ready').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
ln -sfn "$release" "$root/current.next"
mv -Tf "$root/current.next" "$root/current"
trap - ERR
echo "Deployed $revision with $replicas worker(s)."

#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
root=${VPS_PROJECT_DIR:-/opt/fet}
cd "$root/current"
dc() { docker compose --env-file "$root/shared/.env.vps" -p fet "$@"; }
mkdir -p "$root/backups"
stamp=$(date -u +%Y%m%dT%H%M%SZ)
dc exec -T postgres pg_dump -U fet -d fet -Fc > "$root/backups/$stamp.dump"
dc exec -T redis redis-cli --rdb /tmp/fet-backup.rdb
docker cp "$(dc ps -q redis):/tmp/fet-backup.rdb" "$root/backups/$stamp.rdb"
echo "Saved PostgreSQL and Redis backups under $root/backups/$stamp.*"

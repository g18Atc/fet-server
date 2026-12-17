#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
cd /opt/fet/current
dc() { docker compose --env-file /opt/fet/shared/.env.vps -p fet "$@"; }
mkdir -p /opt/fet/backups
stamp=$(date -u +%Y%m%dT%H%M%SZ)
dc exec -T postgres pg_dump -U fet -d fet -Fc > "/opt/fet/backups/$stamp.dump"
dc exec -T redis redis-cli --rdb /tmp/fet-backup.rdb
docker cp "$(dc ps -q redis):/tmp/fet-backup.rdb" "/opt/fet/backups/$stamp.rdb"
echo "Saved PostgreSQL and Redis backups under /opt/fet/backups/$stamp.*"

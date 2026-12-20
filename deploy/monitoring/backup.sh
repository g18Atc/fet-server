#!/usr/bin/env bash
# A stopped backup includes SQLite and any other database files in /app/data.
set -Eeuo pipefail
umask 077
cd /opt/monitoring/uptime-kuma
install -d -m 0700 backups
archive="uptime-kuma-$(date -u +%Y%m%dT%H%M%SZ).tar.gz"
docker compose -p vps-monitoring stop uptime-kuma
trap 'docker compose -p vps-monitoring up -d uptime-kuma' EXIT
docker run --rm \
  -v vps-monitoring_kuma-data:/data:ro \
  -v "$PWD/backups:/backup" alpine:3.23 \
  tar -czf "/backup/$archive" -C /data .
echo "Backup: $PWD/backups/$archive"

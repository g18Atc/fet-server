#!/usr/bin/env bash
# Restore an uploaded custom archive without any connection to the old host.
set -Eeuo pipefail
[[ ${1:-} == --source-quiesced ]] || { echo 'Stop old writers/drain their queue, then pass --source-quiesced' >&2; exit 1; }
archive=$(realpath -- "${2:?Pass the uploaded fet.dump file}")
[[ -s $archive ]] || { echo 'Backup is missing or empty' >&2; exit 1; }
root=${VPS_PROJECT_DIR:-/opt/fet}
dc() { docker compose --env-file "$root/shared/.env.vps" -p fet "$@"; }
dc config --quiet
bash deploy/check-postgres-version.sh
dc up -d --wait postgres redis
dc stop api worker
tables=$(dc exec -T postgres psql -U fet -d fet -Atc "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public'")
[[ $tables == 0 ]] || { echo 'Destination is not empty; refusing to overwrite existing data' >&2; exit 1; }
dc exec -T postgres pg_restore --list < "$archive" > /dev/null
dc exec -T postgres pg_restore -U fet -d fet --single-transaction --no-owner --no-privileges < "$archive"
pending=$(dc exec -T postgres psql -U fet -d fet -Atc "SELECT count(*) FROM timetable_jobs WHERE status IN ('PENDING', 'RUNNING')")
[[ $pending == 0 ]] || { echo 'Restored unfinished jobs remain; reconcile them before enabling deployment' >&2; exit 1; }
echo 'Backup restored. Compare row counts with its manifest before enabling deployment.'

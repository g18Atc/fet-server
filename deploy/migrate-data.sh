#!/usr/bin/env bash
# Run once, with the old API stopped and every old queue drained.
set -Eeuo pipefail
umask 077
[[ ${1:-} == --source-quiesced ]] || { echo 'Stop old writers/drain their queue, then pass --source-quiesced' >&2; exit 1; }
source_env=${2:?Pass a chmod-600 file containing SOURCE_DATABASE_URL}
root=${VPS_PROJECT_DIR:-/opt/fet}
env_file=${FET_ENV_FILE:-$root/shared/.env.vps}
ca_bundle=${FET_SOURCE_CA_FILE:-/etc/ssl/certs/ca-certificates.crt}
[[ -s $ca_bundle ]] || { echo 'Install ca-certificates on the VPS before migrating' >&2; exit 1; }
dc() { docker compose --env-file "$env_file" -p fet "$@"; }
dc config --quiet
bash deploy/check-postgres-version.sh
dc up -d --wait postgres redis
dc stop api worker
tables=$(dc exec -T postgres psql -U fet -d fet -Atc "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public'")
[[ $tables == 0 ]] || { echo 'Destination is not empty; refusing to overwrite existing data' >&2; exit 1; }
mkdir -p "$root/backups"
dump="$root/backups/source-$(date -u +%Y%m%dT%H%M%SZ).dump"
# The URL is read inside the temporary client, never passed as a host CLI argument.
docker run --rm --env-file "$source_env" \
  -v "$ca_bundle:/source-ca.pem:ro" -e PGSSLROOTCERT=/source-ca.pem postgres:18-bookworm sh -ec \
  'exec pg_dump --dbname="$SOURCE_DATABASE_URL" --schema=public --format=custom --no-owner --no-privileges' > "$dump"
[[ -s $dump ]]
dc exec -T postgres pg_restore --list < "$dump" > /dev/null
dc exec -T postgres pg_restore -U fet -d fet --single-transaction --no-owner --no-privileges < "$dump"
pending=$(dc exec -T postgres psql -U fet -d fet -Atc "SELECT count(*) FROM timetable_jobs WHERE status IN ('PENDING', 'RUNNING')")
[[ $pending == 0 ]] || { echo 'Unfinished jobs remain; reconcile them before enabling deployment' >&2; exit 1; }
echo "Data restored from $dump. Verify counts, preserve JWT_SECRET, then enable deployment."

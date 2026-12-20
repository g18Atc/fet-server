# First FET deployment through PuTTY

This walkthrough keeps ODE running, preserves the existing FET database, and deploys:

- Frontend: https://group18atc.duckdns.org/fet/
- API: https://group18atc.duckdns.org/fet/api
- Existing Woodpecker: https://161.97.151.84

Run command blocks in order in one PuTTY session. Stop at an unexpected error.
Replace values written in CAPITALS before running a command. Never run `down -v`
on the VPS. Do not run the demo seed or `deploy/integration.sh` against this live
stack; the integration script is for disposable CI and removes its test volumes.

## 1. Merge the deployment PR and connect

Use a reviewed revision containing the self-hosted deployment scripts. Feature
PRs target `develop`; production releases promote `develop` to `main`. Existing
installations should follow the update instructions rather than bootstrap or
restore their populated database. See [API collection setup](api-reference.md)
and [shared monitoring](uptime-kuma.md) for the current public URLs.

In PuTTY set:

| Field | Value |
| --- | --- |
| Host Name | `161.97.151.84` |
| Port | `22` |
| Connection type | SSH |
| Login username | `root` |

Select your existing private key in PuTTY's SSH authentication settings if you use
key authentication; otherwise enter the server password when prompted. Password
typing is invisible. Verify a new host fingerprint against the provider console
before accepting it. Once logged in:

```bash
whoami
hostname
docker --version
docker compose version
docker ps --format 'table {{.Names}}\t{{.Image}}\t{{.Ports}}'
```

Expected: `root`, a working Docker/Compose installation, and the existing ODE,
Caddy, and Woodpecker containers. Do not reinstall Docker or start a second ODE
stack. If needed, install only these small terminal utilities:

```bash
apt-get update
apt-get install -y git nano openssl curl ca-certificates
update-ca-certificates
```

## 2. Identify the existing ODE checkout and project

```bash
docker ps --filter label=com.docker.compose.service=caddy \
  --format 'table {{.ID}}\t{{.Names}}\t{{.Ports}}'
```

Choose the running **ODE Caddy** container from this table. Replace the value below
with its ID, then inspect its Compose labels:

```bash
ODE_CADDY=PASTE_ODE_CADDY_CONTAINER_ID
ODE_PROJECT_DIR=$(docker inspect -f '{{ index .Config.Labels "com.docker.compose.project.working_dir" }}' "$ODE_CADDY")
ODE_PROJECT_NAME=$(docker inspect -f '{{ index .Config.Labels "com.docker.compose.project" }}' "$ODE_CADDY")
printf 'ODE directory: %s\nODE project: %s\n' "$ODE_PROJECT_DIR" "$ODE_PROJECT_NAME"
test -f "$ODE_PROJECT_DIR/docker-compose.yml"
test -f "$ODE_PROJECT_DIR/docker-compose.woodpecker.yml"
test -f "$ODE_PROJECT_DIR/.env"
```

The `test` commands should return silently. If these labels are absent or the
files do not exist, locate the existing checkout before continuing. The old ODE
walkthrough used `/root/apps/de_solver`, but use the live labels rather than
assuming that path or changing its Compose project name.

## 3. Download the FET deployment code

```bash
install -d -m 700 /opt/fet/shared /opt/fet/releases /opt/fet/incoming /opt/fet/backups
install -d -m 755 /opt/fet/frontend
```

For a first checkout:

```bash
git clone --branch develop https://github.com/g18Atc/fet-server.git /opt/fet/source
```

If `/opt/fet/source` already exists, inspect its status instead of cloning over it:

```bash
git -C /opt/fet/source status --short
git -C /opt/fet/source branch --show-current
```

Continue only with a clean checkout on `develop`, then:

```bash
git -C /opt/fet/source pull --ff-only origin develop
FET_REVISION=$(git -C /opt/fet/source rev-parse HEAD)
FET_RELEASE="/opt/fet/releases/$FET_REVISION"
export FET_IMAGE_TAG="$FET_REVISION"
if [ ! -d "$FET_RELEASE" ]; then
  mkdir "$FET_RELEASE"
  git -C /opt/fet/source archive "$FET_REVISION" | tar -x -C "$FET_RELEASE"
fi
cd "$FET_RELEASE"
test -f deploy/ode/compose.fet.yaml
bash deploy/preflight.sh
```

The preflight must report amd64/x86_64 and Compose >=2.24. Check memory/CPU
headroom after ODE and CI usage. The existing Caddy should already own ports
80/443; FET will use only host-loopback ports 3100/3101.

## 4. Configure FET secrets and the shared network

Do not overwrite an existing FET environment file:

```bash
if [ ! -f /opt/fet/shared/.env.vps ]; then
  cp deploy/vps.env.example /opt/fet/shared/.env.vps
fi
chmod 600 /opt/fet/shared/.env.vps
openssl rand -hex 32
openssl rand -hex 32
```

Use the two generated values as the **new local** PostgreSQL and Redis passwords.
Retrieve the current FET `JWT_SECRET` from its existing secrets/environment
settings and preserve that exact value. Edit:

```bash
nano /opt/fet/shared/.env.vps
```

Fill the first three fields and retain these deployment settings:

```dotenv
POSTGRES_PASSWORD=YOUR_NEW_HEX_POSTGRES_PASSWORD
REDIS_PASSWORD=YOUR_NEW_HEX_REDIS_PASSWORD
JWT_SECRET=YOUR_EXISTING_FET_JWT_SECRET
CORS_ORIGINS=https://group18atc.duckdns.org
AUTH_COOKIE_SAMESITE=lax
WORKER_REPLICAS=1
WORKER_CONCURRENCY=1
FET_HTTP_PORT=3100
FET_WEB_PORT=3101
FET_FRONTEND_DIR=/opt/fet/frontend
FET_SITE_ADDRESS=group18atc.duckdns.org
COMPOSE_PROFILES=
FET_PROXY_NETWORK=fet_ingress
```

Start with one worker on this shared VPS; use two if resources allow. In nano,
save with Ctrl+O, Enter; exit with Ctrl+X. Keep passwords and JWT values private.
If the existing JWT contains `$` or `#`, quote that value with single quotes in
the Compose environment file so it is preserved literally.

```bash
docker network inspect fet_ingress >/dev/null 2>&1 || docker network create fet_ingress
fet() {
  docker compose --env-file /opt/fet/shared/.env.vps -p fet \
    -f "$FET_RELEASE/compose.yaml" \
    -f "$FET_RELEASE/deploy/compose.proxy.yaml" "$@"
}
fet config --quiet
fet build api
docker pull postgres:18-bookworm
docker pull redis:7.2-bookworm
docker pull caddy:2-alpine
```

These commands validate/build/download before the old FET service is stopped.
They do not restore data, start the new API, or change ODE. Build errors must be
resolved before proceeding to the maintenance window.

## 5. Prepare the source database connection

Retrieve the existing FET database's direct connection URL, not ODE's URL. Keep
its username, password, hostname, and database; use `sslmode=verify-full`.
Edit it outside Git rather than pasting the secret into a command:

```bash
test -f /root/fet-source.env || install -m 600 /dev/null /root/fet-source.env
nano /root/fet-source.env
```

Put one unquoted line in that file:

```dotenv
SOURCE_DATABASE_URL=postgresql://USER:PASSWORD@SOURCE_HOST/DATABASE?sslmode=verify-full
```

Use `&sslmode=verify-full` if the real URL already has other query parameters,
and replace an existing weaker sslmode instead of adding a duplicate. Do not
paste these credentials into chat. Check source access/version:

```bash
docker run --rm --env-file /root/fet-source.env \
  -v /etc/ssl/certs/ca-certificates.crt:/source-ca.pem:ro \
  -e PGSSLROOTCERT=/source-ca.pem \
  postgres:18-bookworm sh -ec \
  'exec psql "$SOURCE_DATABASE_URL" -X -v ON_ERROR_STOP=1 -c "SHOW server_version;"'
```

The source must be PostgreSQL <=18 for this migration toolchain. Stop if it is
newer or TLS/access fails; do not disable certificate verification. The client
mounts the VPS CA bundle explicitly, because the PostgreSQL image may not include
its own system CA store. Keep `sslmode=verify-full`. See
[PostgreSQL certificate settings](https://www.postgresql.org/docs/17/libpq-ssl.html).

Create a count query used to compare the frozen source with the restored copy:

```bash
cat > /opt/fet/shared/counts.sql <<'SQL'
SELECT 'users', count(*) FROM users
UNION ALL SELECT 'organizations', count(*) FROM organizations
UNION ALL SELECT 'projects', count(*) FROM projects
UNION ALL SELECT 'project_memberships', count(*) FROM project_memberships
UNION ALL SELECT 'timetable_jobs', count(*) FROM timetable_jobs
UNION ALL SELECT 'timetable_allocations', count(*) FROM timetable_allocations
ORDER BY 1;
SQL
```

## 6. Freeze old FET writes, drain jobs, and restore

This is the maintenance window. Prevent new requests to the **old FET** service,
allow its queue/solvers to drain, then stop its old API and workers using their
current hosting controls. If FET still runs on Render, this part uses its hosting
dashboard. Do not stop ODE, Caddy, Woodpecker, or the source database.

All old queue states that can still execute must be empty: waiting, active,
delayed, prioritized, and waiting-children. On the frozen source, this must show
zero unfinished rows as well:

```bash
docker run --rm --env-file /root/fet-source.env \
  -v /etc/ssl/certs/ca-certificates.crt:/source-ca.pem:ro \
  -e PGSSLROOTCERT=/source-ca.pem \
  postgres:18-bookworm sh -ec \
  'exec psql "$SOURCE_DATABASE_URL" -X -v ON_ERROR_STOP=1 -c "SELECT count(*) AS unfinished_jobs FROM timetable_jobs WHERE status IN ('\''PENDING'\'', '\''RUNNING'\'');"'
```

Resolve unfinished jobs before continuing; do not clear the source or fake their
completion. Save baseline counts and restore:

```bash
docker run --rm --env-file /root/fet-source.env \
  -v /etc/ssl/certs/ca-certificates.crt:/source-ca.pem:ro \
  -e PGSSLROOTCERT=/source-ca.pem \
  -v /opt/fet/shared/counts.sql:/counts.sql:ro postgres:18-bookworm sh -ec \
  'exec psql "$SOURCE_DATABASE_URL" -X -At -v ON_ERROR_STOP=1 -f /counts.sql' \
  > /opt/fet/shared/source-counts.txt
cd "$FET_RELEASE"
bash deploy/migrate-data.sh --source-quiesced /root/fet-source.env
fet exec -T postgres psql -U fet -d fet -X -At -v ON_ERROR_STOP=1 \
  < /opt/fet/shared/counts.sql > /opt/fet/shared/restored-counts.txt
diff -u /opt/fet/shared/source-counts.txt /opt/fet/shared/restored-counts.txt
```

Expected: restore succeeds and `diff` prints nothing. A source backup is kept
under `/opt/fet/backups/`. The script refuses a nonempty destination. If it
reports existing data or unfinished rows, stop and inspect; do not delete volumes
to force it through. Do not run demo seeding.

## 7. Start the VPS API and workers

After the restore/count comparison succeeds:

```bash
touch /opt/fet/shared/deploy-enabled
cd "$FET_RELEASE"
bash deploy/deploy.sh "$FET_REVISION"
fet ps -a
curl --fail http://127.0.0.1:3100/health/ready
curl --fail http://127.0.0.1:3101/fet/health/ready
```

Expected: PostgreSQL, Redis, API, worker, and web gateway are healthy; `migrate`
has exited with code 0. Both readiness URLs return `status: ready`. The script
sets `/opt/fet/current` only after successful startup. If it fails:

```bash
fet logs --tail=120 api worker web postgres redis migrate
```

Resolve errors before touching public routing. The real frontend is not yet
published, so `/fet/` may still return 404 at this point.

## 8. Add FET routing to the existing ODE Caddy

Back up the current ODE environment and Caddyfile privately, then stage the
overlay. This does not edit ODE's tracked source files:

```bash
install -d -m 700 /opt/fet/shared/ode-before-fet
cp -n "$ODE_PROJECT_DIR/.env" /opt/fet/shared/ode-before-fet/ode.env
cp -n "$ODE_PROJECT_DIR/Caddyfile" /opt/fet/shared/ode-before-fet/Caddyfile
chmod 600 /opt/fet/shared/ode-before-fet/ode.env
cp "$FET_RELEASE/deploy/ode/Caddyfile" /opt/fet/shared/ode-Caddyfile
cp "$FET_RELEASE/deploy/ode/compose.fet.yaml" /opt/fet/shared/ode-compose.fet.yaml
diff -u "$ODE_PROJECT_DIR/Caddyfile" /opt/fet/shared/ode-Caddyfile
```

The expected difference is the added FET handler and comments. If you have
additional live ODE routes, preserve them in the staged file before continuing.
`diff` returning 1 for expected differences is normal.

```bash
ode() {
  docker compose --env-file "$ODE_PROJECT_DIR/.env" \
    --project-directory "$ODE_PROJECT_DIR" -p "$ODE_PROJECT_NAME" \
    -f "$ODE_PROJECT_DIR/docker-compose.yml" \
    -f "$ODE_PROJECT_DIR/docker-compose.woodpecker.yml" \
    -f /opt/fet/shared/ode-compose.fet.yaml "$@"
}
ode config --quiet
ode run --rm --no-deps caddy caddy validate --config /etc/caddy/Caddyfile
ode up -d --no-deps caddy
curl --fail https://group18atc.duckdns.org/fet/api
curl --fail https://group18atc.duckdns.org/fet/health/ready
curl --fail -o /dev/null https://group18atc.duckdns.org/ode/
curl --fail -I https://161.97.151.84
```

Caddy is briefly recreated to add its network/config mount. The ODE app/database
and Woodpecker containers are left running; their TLS volumes are retained.
After Kuma HTTPS is enabled, use all four Compose files from [the monitoring guide](uptime-kuma.md) for Caddy maintenance. Before that step, retain these three files. Keep `COMPOSE_PROFILES`
empty in FET; do not start its standalone public `edge` profile here.

## 9. Prepare and publish the frontend

The private `g18Atc/fet-frontend` repository needs its own GitHub read access.
Use an existing authorized account key. A deploy key authorized only for ODE
will not automatically grant access to this repository. If needed, add a separate
read-only deploy key through the frontend repository's GitHub settings, or use
WinSCP to upload a checkout/build from your computer.

With working GitHub SSH access:

```bash
git clone --branch develop git@github.com:g18Atc/fet-frontend.git /opt/fet/frontend-source
cd /opt/fet/frontend-source
```

If that directory already exists, inspect its branch/status instead of cloning
over it. Prefer merging the frontend prefix fix through its normal PR flow
before production. For a first manual build of an unpatched checkout:

```bash
git switch -c deploy/fet-vps-prefix
git apply --check /opt/fet/source/deploy/frontend-prefix.patch
git apply /opt/fet/source/deploy/frontend-prefix.patch
git apply --check /opt/fet/source/deploy/frontend-logo-prefix.patch
git apply /opt/fet/source/deploy/frontend-logo-prefix.patch
git diff -- src/main.tsx vite.config.js src/pages/Login.tsx src/pages/Register.tsx
git add src/main.tsx vite.config.js src/pages/Login.tsx src/pages/Register.tsx
git commit -m 'fix(deploy): support the /fet frontend base path'
```

If the patch is already present, skip reapplying it. If it no longer applies,
adapt the router basename/font-prefix changes in the current frontend source.
If Git asks for an identity, configure your usual name/email in this checkout
and repeat the commit. Keep the commit and submit it through the frontend's
normal PR process rather than losing it on the next checkout update.

```bash
cp /opt/fet/source/deploy/frontend.env.example .env.production.local
docker run --rm -v "$PWD:/workspace" -w /workspace node:24-bookworm-slim \
  sh -ec 'npm ci --ignore-scripts && npm run build -- --base=/fet/'
FRONTEND_REVISION=$(find dist -type f -print0 | sort -z | xargs -0 sha256sum | sha256sum | cut -c1-40)
bash /opt/fet/source/deploy/publish-frontend.sh "$PWD/dist" "$FRONTEND_REVISION"
```

The Docker build avoids installing Node on the VPS. The supplied environment
contains `VITE_API_BASE_URL=https://group18atc.duckdns.org/fet` and
`VITE_API_URL=https://group18atc.duckdns.org/fet/api`. Do not add another `/api`
to the general base: that client appends it itself. The publisher checks the
asset prefix and atomically switches the frontend release.

### Repair logos in an already published frontend

The login and registration logos must respect Vite's `/fet/` base path. If
the browser requests `/college-logo.webp` and gets 404, update the backend
checkout to include `deploy/frontend-logo-prefix.patch`, then run this block.
It preserves existing frontend changes and stops if the patch cannot apply.

```bash
(
  set -euo pipefail
  cd /opt/fet/frontend-source
  patch_file=/opt/fet/source/deploy/frontend-logo-prefix.patch
  if git apply --check "$patch_file"; then
    git apply "$patch_file"
  elif git apply --reverse --check "$patch_file"; then
    echo 'Logo patch already applied'
  else
    echo 'Frontend source differs; inspect the logo paths before rebuilding' >&2
    exit 1
  fi
  docker run --rm -v "$PWD:/workspace" -w /workspace node:24-bookworm-slim \
    sh -ec 'npm ci --ignore-scripts && npm run build -- --base=/fet/'
  FRONTEND_REVISION=$(find dist -type f -print0 | sort -z | xargs -0 sha256sum | sha256sum | cut -c1-40)
  bash /opt/fet/source/deploy/publish-frontend.sh "$PWD/dist" "$FRONTEND_REVISION"
)
curl --fail -I https://group18atc.duckdns.org/fet/college-logo.webp
```

Then hard-refresh the browser and sign in again. A 401 from session/refresh
while signed out is expected; project requests require authentication. If
401 responses continue after a successful login, inspect the Network tab's
full request URL (it must start with `/fet/api/`) and whether the login
response sets a cookie and subsequent requests send it. Do not share cookie
or token values.

## 10. Verify through the browser

```bash
curl --fail -I https://group18atc.duckdns.org/fet/
curl --fail https://group18atc.duckdns.org/fet/health/ready
fet ps -a
```

In a browser open https://group18atc.duckdns.org/fet/ and verify:

1. Sign in with an existing account. Cookies from the old domain do not transfer.
2. Open an existing project and saved timetable to verify restored data.
3. Generate a small timetable and watch live SSE progress until completion.
4. Start a sufficiently long job, cancel it, and verify it reaches CANCELLED.
5. Navigate inside the frontend, then refresh that deep link. Assets and API
   requests must stay under `/fet/`; check browser Network for failures.
6. Confirm ODE and the existing Woodpecker page still work.

Keep the old FET database/Redis available but its writers stopped until the new
installation is accepted. After users write to the VPS database, simply switching
back to the frozen source would lose those new writes.

## 11. Enable later automatic backend deployments

Do this outside an active Woodpecker build. Extend the existing ODE environment's
repository-owner list, preserving every other setting:

```bash
nano "$ODE_PROJECT_DIR/.env"
```

Ensure `WOODPECKER_REPO_OWNERS` includes `g18Atc`, retaining any other owners
already present. Both FET repositories now use this owner. After any edit:

```bash
ode up -d --no-deps woodpecker-server
```

In https://161.97.151.84 enable `g18Atc/fet-server`, set its configuration
path to `.woodpecker.yml`, and its workflow limit to 1. Add these repository
secrets, allowed for trusted push events only:

| Secret | Value |
| --- | --- |
| `vps_host` | `161.97.151.84` |
| `vps_user` | `root` |
| `vps_ssh_port` | `22` |
| `vps_project_dir` | `/opt/fet`, not the ODE checkout |
| `vps_ssh_key` | Existing ODE CI-to-VPS OpenSSH private key, already authorized for root |
| `vps_known_hosts` | Verified VPS host-key entry, same host as ODE |

Generate the known-hosts entry from the already trusted VPS session:

```bash
ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub
printf '161.97.151.84 %s\n' "$(cut -d ' ' -f 1,2 /etc/ssh/ssh_host_ed25519_key.pub)"
```

Copy the complete OpenSSH private key directly into the CI secret field, with
real line breaks. Do not use a `.pub` file or a PuTTY `.ppk` file. FET's database,
Redis, and JWT secrets stay in `/opt/fet/shared/.env.vps`.

A subsequent reviewed push/merge to `main` runs tests and deploys that backend
commit. PR events run tests only. The frontend has its own main-branch pipeline.
Follow [the two-repository CI setup](woodpecker-main-deployment.md) to activate
both repositories. Promote the deployment changes to `main` before enabling CI.
ODE keeps its own main-branch deployment workflow and existing agent.

## 12. Useful commands after deployment

```bash
cd /opt/fet/current
docker compose --env-file /opt/fet/shared/.env.vps -p fet ps -a
docker compose --env-file /opt/fet/shared/.env.vps -p fet logs --tail=100 api worker web
bash deploy/backup.sh
```

Back up PostgreSQL, Redis, frontend releases, and configuration to independent
storage. See [the deployment reference](vps-deployment.md) for rollback and
maintenance. `migrate` being exited with code 0 is expected. Ctrl+C stops a log
viewer; it does not stop the services.

If PuTTY disconnects mid-setup, reconnect and re-establish `ODE_PROJECT_DIR`,
`ODE_PROJECT_NAME`, `FET_REVISION`, `FET_RELEASE`, and the helper functions before
resuming. Do not repeat the restore or regenerate initialized database passwords.

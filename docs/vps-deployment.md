# Self-hosted VPS deployment

Frontend: `https://group18atc.duckdns.org/fet/`.
API: `https://group18atc.duckdns.org/fet/api`.

For a first deployment, follow the [ordered PuTTY walkthrough](putty-deployment.md).

This setup reuses the infrastructure in `ode_platform` (`g18Atc/de_solver`):
its running Caddy container, DuckDNS domain/TLS state, Woodpecker server/agent,
and SSH deployment credentials. It does not install a second public proxy or CI
server. FET keeps its own PostgreSQL 18 and BSD-licensed Redis 7.2 containers,
volumes, migrations, and backups under Compose project `fet`.

## 1. Settings reused from ODE

| Setting | This installation |
| --- | --- |
| VPS | `161.97.151.84` |
| SSH | `root`, port `22` |
| Application domain | `group18atc.duckdns.org` |
| Existing CI URL | `https://161.97.151.84` |
| Shared public ingress | ODE's `caddy` service on ports 80/443 |
| Existing Caddy environment | Keep `CADDY_DOMAIN`, `CADDY_EMAIL`, and `WOODPECKER_DOMAIN` unchanged |
| Woodpecker configuration | `.woodpecker.yml`, matching ODE |
| CI secret names | `vps_ssh_key`, `vps_host`, `vps_user`, `vps_project_dir`, `vps_known_hosts`, `vps_ssh_port` |
| FET deployment root | `/opt/fet` (different from the ODE checkout) |
| Shared ingress network | `fet_ingress`; only the FET web gateway joins it |
| Internal FET upstream | `fet-web:80` |
| Deployment branch | FET uses `main`; ODE retains its existing `main` workflow |

The ODE files were inspected locally; the live host was not modified. The exact
ODE checkout path and secret values are not recorded in those files. Use the
existing checkout in PuTTY and the existing credentials in Woodpecker; do not
replace the ODE environment, OAuth app, agent secret, TLS volumes, or database.

The VPS already has Docker/Compose and Woodpecker. Run `bash deploy/preflight.sh`
from the FET release to check Linux amd64, Compose >=2.24, resources, and listeners.
The pinned FET solver requires amd64. Start with two worker replicas at concurrency
1 only if CPU/memory headroom remains after ODE and Woodpecker workloads; otherwise
set `WORKER_REPLICAS=1`. Database/Redis ports stay private. Optional loopback ports
3100 (API) and 3101 (web gateway) do not compete with ODE's app port 10000.

Prepare the FET source directory using section 5 before copying files below.

## 2. Configure persistent secrets

Copy `deploy/vps.env.example` to `/opt/fet/shared/.env.vps`, chmod 600, and edit
it on the VPS. Generate each database/Redis password with `openssl rand -hex 32`
so it is safe inside connection URLs. Generate a strong `JWT_SECRET` for a new
installation, or **preserve the existing JWT_SECRET** for a migration. Changing
it invalidates existing JWTs and signed calendar links. PostgreSQL sessions and
refresh tokens are included in the database migration, but a new domain still
requires browser sign-in because old-domain cookies do not transfer.

`sslmode=disable` applies only to local PostgreSQL over the Docker network;
external Neon source connections continue to require verified TLS. Redis uses
a password and AOF persistence with `noeviction`, as required for reliable
BullMQ queues. Do not carry `REDIS_TOKEN` or Upstash variables into the stack.
Keep these credentials fixed across app releases. Changing a PostgreSQL env
password alone does not change the password in an initialized data volume.

The default `CORS_ORIGINS=https://group18atc.duckdns.org` and
`AUTH_COOKIE_SAMESITE=lax` support the frontend and API on the same origin.
For temporary use of the old Cloudflare frontends, add their exact origins to
CORS and set `AUTH_COOKIE_SAMESITE=none`. Keep frontend API requests credentialed
or use the existing bearer-token flow.

## 3. Connect to ODE's existing Caddy

Leave `COMPOSE_PROFILES` empty. The populated VPS example sets
`FET_PROXY_NETWORK=fet_ingress`, `FET_FRONTEND_DIR=/opt/fet/frontend`, and the
public domain. The internal `web` service serves the SPA and forwards only
`/fet/api...` and known health paths to the API. ODE's Caddy forwards `/fet` and
`/fet/*` to `fet-web:80` without stripping the prefix. `/ode*`, ODE's root fallback,
and the imported Woodpecker IP-certificate configuration are preserved.

From the FET source/release on the VPS:

```bash
install -d -m 700 /opt/fet/shared
install -d -m 755 /opt/fet/frontend
docker network inspect fet_ingress >/dev/null 2>&1 || docker network create fet_ingress
cp deploy/ode/Caddyfile /opt/fet/shared/ode-Caddyfile
cp deploy/ode/compose.fet.yaml /opt/fet/shared/ode-compose.fet.yaml
```

The supplied `deploy/ode/Caddyfile` is based on the inspected ODE file, adding
only the FET handler. Compare it with the live version first if you have changed
ODE routing since that checkout. The overlay mounts this separate file, so ODE's
tracked Caddyfile remains clean and its existing deploy guard continues to work.

In PuTTY, set `ODE_PROJECT_DIR` to the **existing** ODE checkout `/root/ode_platform/de_solver`. Run:

```bash
cd "$ODE_PROJECT_DIR"
docker compose -f docker-compose.yml -f docker-compose.woodpecker.yml \
  -f /opt/fet/shared/ode-compose.fet.yaml config --quiet
docker compose -f docker-compose.yml -f docker-compose.woodpecker.yml \
  -f /opt/fet/shared/ode-compose.fet.yaml run --rm --no-deps caddy \
  caddy validate --config /etc/caddy/Caddyfile
docker compose -f docker-compose.yml -f docker-compose.woodpecker.yml \
  -f /opt/fet/shared/ode-compose.fet.yaml up -d --no-deps caddy
```

Before Kuma is enabled, retain these three files for Caddy maintenance; omitting the overlay when
recreating Caddy would remove FET's route/network. ODE's normal pipeline targets
only `db app`, so it leaves this shared proxy and the CI services running.
Do not change ODE's Compose project name or start another copy of its stack.
Once Kuma is enabled, append its fourth overlay as shown in [monitoring operations](uptime-kuma.md#routine-operations-and-backup); do not recreate Caddy with only the three-file command above.

Its existing TLS volumes, ACME email, domain, and Woodpecker configuration remain
in use. No new certificate or OAuth registration is required for `/fet/`.
The private gateway trusts forwarded headers only from private/loopback peers,
and the API trusts the two configured proxy hops, preserving client IP and HTTPS
information. Keep the gateway private as configured; do not expose port 3101 on
all host interfaces.

For a host-managed proxy instead, route the whole `/fet` prefix to
`127.0.0.1:3101`, retaining the prefix and disabling SSE buffering. The standalone
`edge` profile is only for a separate host with no existing public proxy; leave
`FET_PROXY_NETWORK` empty there.

### Frontend build and publication

The inspected UI is `g18Atc/fet-frontend`, locally under
`FET-UI/material-tailwind-dashboard-react-main`. It currently mounts
`BrowserRouter` without a basename, and its custom font preloader writes root
asset paths. A proxy change alone cannot make that build work under `/fet/`.

`deploy/frontend-prefix.patch` is a ready-to-apply patch for that inspected
frontend revision. It makes BrowserRouter use Vite's resolved base and makes
font preloads respect the same base. Apply/check it in the frontend repository
and commit it through its normal release flow; this backend PR does not modify
that repository. If its source has moved, adapt the two small changes there.

```bash
# In the frontend checkout, with the FET backend source at /opt/fet/source:
git apply --check /opt/fet/source/deploy/frontend-prefix.patch
git apply /opt/fet/source/deploy/frontend-prefix.patch
cp /opt/fet/source/deploy/frontend.env.example .env.production.local
npm ci --ignore-scripts
npm run build -- --base=/fet/
# Record the frontend commit after committing the prefix changes:
frontend_revision=$(git rev-parse HEAD)
bash /opt/fet/source/deploy/publish-frontend.sh "$PWD/dist" "$frontend_revision"
```

The build-time values are already filled for this UI's actual API clients:

```dotenv
VITE_API_BASE_URL=https://group18atc.duckdns.org/fet
VITE_API_URL=https://group18atc.duckdns.org/fet/api
VITE_USE_MOCK_API=false
VITE_AUTH_MODE=api
```

The general client appends `/api/...` to `VITE_API_BASE_URL`; setting it to
`.../fet/api` would produce `/fet/api/api/...`. Authentication's explicit
`VITE_API_URL` includes `/api`. The backend API itself remains at `/fet/api`.

You can build on another machine and copy the resulting dist directory to the
VPS before running `publish-frontend.sh`. It validates the build prefix, rejects
root asset references and symlinks, and switches a `current` symlink atomically
inside `/opt/fet/frontend`. Existing frontend releases remain available for
rollback. It never alters the ODE app or backend database. API deploys preserve
the frontend directory. A backend-only first deployment can be healthy before
UI publication; `/fet/` will not show the real UI until a valid build is published.

The gateway redirects `/fet` to `/fet/`, supports SPA deep links, and returns
404 for missing JS assets. API responses and reserved operational paths never
fall through to the SPA. Back up the frontend directory independently.

## 4. Migrate existing data once

The source was inspected and reports PostgreSQL 18.7. The stack now uses
PostgreSQL 18 and a separate `postgres-data-v18` volume mounted at
`/var/lib/postgresql`. Existing PostgreSQL 17 containers are refused by the
deployment/restore scripts; preserve their volumes and plan any existing-target
migration explicitly. Never point a PostgreSQL 18 server at PostgreSQL 17 files.

For an uploaded custom-format backup, no source connection or source CA is needed:

```bash
# From the new release directory, after freezing the old FET writers:
bash deploy/restore-backup.sh --source-quiesced /opt/fet/backups/fet.dump
```

The destination must be empty. Compare restored counts with the accompanying
manifest, and retain the existing JWT_SECRET. A snapshot taken while the old
app still accepts writes must be refreshed at final cutover.

Take and retain a source backup before cutover. The repository does not contain
production data. Do not run the dataset seed during migration: it is demo data.

1. Put the old API into maintenance / stop new requests. Drain the old BullMQ
   queue: waiting, active, delayed, prioritized, and waiting-children counts must
   all be zero. Wait for running native FET processes to finish, then stop old
   API/workers. Do not let two deployments write to different databases.
2. Keep the old deployment, Neon database, and Upstash instance available for
   rollback until the migrated installation has been verified. The new Redis
   starts empty; completed jobs/results live in PostgreSQL. Cached progress and
   old Redis retention history are intentionally rebuilt. Pending jobs must
   finish before cutover, or be explicitly cancelled and resubmitted later.
3. Extract this release on the VPS and run commands from its repository root.
   Create a chmod-600 file outside Git containing
   `SOURCE_DATABASE_URL=postgresql://...?...sslmode=verify-full` (use a proper
   `&sslmode=verify-full` if the URL already has query parameters). Prefer the
   source database's direct connection endpoint. Do not paste it into shell
   history. Source PostgreSQL must be <=18 for the supplied pg_dump 18 client;
   check `SHOW server_version` and adjust the client/target together if needed.
4. Run:

   ```bash
   bash deploy/migrate-data.sh --source-quiesced /secure/path/source.env
   ```

   This starts only local PostgreSQL/Redis, refuses a nonempty destination,
   makes a custom-format source backup, restores transactionally without old
   cloud ownership/privileges, and refuses to proceed with unfinished job rows.
   The source client mounts the VPS CA bundle for verified TLS. Install the VPS
   `ca-certificates` package first; the PostgreSQL image may omit its own bundle.
   It does not delete the source data or enable automatic deployment.
5. Compare row counts for users, organizations, projects, memberships,
   timetable_jobs, and timetable_allocations with the frozen source. Check
   existing memberships and a completed result. Keep the original JWT secret.
   The deploy migration service then applies any outstanding versioned schema
   migrations before API/workers start.

For a deliberately empty installation, skip the restore. Migrations create the
schema; register an account and explicitly promote the intended administrator:

```bash
docker compose --env-file /opt/fet/shared/.env.vps -p fet exec postgres psql -U fet -d fet
# In psql, use the actual registered email:
# UPDATE users SET role = 'ADMIN' WHERE email = 'your-email@example.org';
```

## 5. First release and Woodpecker

After this PR is merged, prepare the first source release in PuTTY:

```bash
install -d -m 700 /opt/fet/shared /opt/fet/releases /opt/fet/incoming /opt/fet/backups
git clone --branch main https://github.com/g18Atc/fet-server.git /opt/fet/source
cd /opt/fet/source
revision=$(git rev-parse HEAD)
mkdir -p "/opt/fet/releases/$revision"
git archive "$revision" | tar -x -C "/opt/fet/releases/$revision"
cd "/opt/fet/releases/$revision"
bash deploy/preflight.sh
cp deploy/vps.env.example /opt/fet/shared/.env.vps
chmod 600 /opt/fet/shared/.env.vps
# Edit .env.vps, configure the existing proxy, and complete step 4 before continuing.
```

Deploy immutable Git archives into `/opt/fet/releases/<40-character-commit-sha>`.
From an extracted release, after verifying the data cutover, enable deployment
and run:

```bash
touch /opt/fet/shared/deploy-enabled
cd /opt/fet/releases/<commit-sha>
bash deploy/deploy.sh <commit-sha>
```

The script serializes deployments with `flock`, builds before stopping the old
app, retains existing database/Redis containers, drains workers for up to 11
minutes, backs up PostgreSQL, runs migrations, and waits for the API and every
worker to become healthy. It updates `/opt/fet/current` only after success.
There is a maintenance window during the drain/migration/start sequence; this
single-VPS deployment does not promise zero downtime.

Reuse the Woodpecker server at `https://161.97.151.84`. Its ODE setup defaults
`WOODPECKER_REPO_OWNERS` to `g18Atc`, which now includes both FET repositories.
Keep any additional owners already allowed in the existing ODE `.env`.
Only if that allowlist needs changing, apply the edit and then proceed below.
From the existing ODE checkout, recreate only `woodpecker-server` with all three
Compose files, outside a running workflow:

```bash
docker compose -f docker-compose.yml -f docker-compose.woodpecker.yml \
  -f /opt/fet/shared/ode-compose.fet.yaml up -d --no-deps woodpecker-server
```

Activate `g18Atc/fet-server`, keep the default `.woodpecker.yml` path, and
set its workflow limit to 1. The existing ODE agent already runs one workflow
at a time; reuse it rather than creating another Docker agent.
Configure these repository secrets, restricted to **push** events on trusted
`main` commits (never grant deployment secrets to pull requests):

| Secret | Value |
| --- | --- |
| `vps_ssh_key` | Reuse the existing ODE CI OpenSSH private key, already authorized for root |
| `vps_known_hosts` | Verified OpenSSH known_hosts entry for the VPS (include `[161.97.151.84]:PORT` for nonstandard ports) |
| `vps_host` | `161.97.151.84` (same as ODE) |
| `vps_user` | `root` (same as ODE) |
| `vps_project_dir` | `/opt/fet` (**different from ODE**, points to the FET release root) |
| `vps_ssh_port` | `22` (same as ODE) |

Verify the SSH host fingerprint through the VPS console or an already trusted
connection before saving known_hosts. The pipeline enforces host-key checking;
it does not trust a fresh ssh-keyscan result. Database/Redis/JWT secrets stay
in the VPS environment file and are not uploaded by CI.

Woodpecker triggers only on push or merge to `main` (pull requests and
non-`main` branches do not trigger pipelines). A push/merge to `main` runs
tests, copies exactly that commit via SSH/SCP, and invokes the VPS deployment
script. Like ODE, a delayed pipeline skips deployment if its branch has already
advanced. CRLF private keys are normalized and validated before SSH; PuTTY
`.ppk` files must be exported to OpenSSH format for CI. Adding the
repository alone does not deploy. CI needs outbound SSH access to the VPS.
No Docker socket or privileged Woodpecker plugin is needed in the agent.
The GitHub `VPS Integration` workflow verifies the real container stack only on
a disposable Linux runner if Actions is enabled. Do not move that job onto the
production Woodpecker agent: its cleanup uses Compose project `fet` and removes
volumes. CircleCI configuration is removed. Complete the account-side
[CircleCI disconnection](circleci-removal.md) to stop external triggers too.

## 6. Verify and operate

```bash
cd /opt/fet/current
docker compose --env-file /opt/fet/shared/.env.vps -p fet ps
curl --fail https://group18atc.duckdns.org/fet/
curl --fail https://group18atc.duckdns.org/fet/api
curl --fail https://group18atc.duckdns.org/fet/health/ready
docker compose --env-file /opt/fet/shared/.env.vps -p fet logs --tail=100 api worker web
```

Verify sign-in, an existing project/result, a small real solve, live SSE progress,
and cancellation through the public URL. A worker's health check uses its own
heartbeat plus database/Redis access. Cancellation crosses container boundaries
using a durable Redis request, and shutdown leaves connections open until the
solver has persisted its result. A cancellation may return HTTP 202 with
`cancellationRequested: true`; poll the job until it reaches `CANCELLED` (or
another terminal state if completion won the race).

Keep PostgreSQL/Redis/Caddy data volumes across deploys. Never run `down -v` on
the VPS. A health check reports failure but does not itself restart an unhealthy
Docker process: inspect `compose ps` and logs, then restart the affected service.
Container exit/reboot is handled by `restart: unless-stopped`. Redis AOF can
lose roughly the last second after an abrupt power loss; PostgreSQL remains the
durable source of completed job results. Backups are still required.

Run `bash deploy/backup.sh` for PostgreSQL custom-format and Redis RDB backups.
Schedule it via the VPS cron, for example daily, and copy backups to independent
storage with your own retention policy. Same-disk backups do not protect against
VPS/disk loss. The two snapshots are not atomic together; drain the app if a
consistent queue-and-database recovery point is required. Test restoration into
a separate project before relying on a backup.

For an application rollback, run the previous release's `deploy/deploy.sh` with
its SHA. On a failed new release the script also attempts to restart the prior
application automatically, retaining the schema and volumes. Schema changes
must be backward compatible; there is no automatic destructive database
rollback. If a schema/data rollback is required, stop all writers first and
restore a verified PostgreSQL backup into a fresh database before switching.
Once users write to the new VPS database, switching back to the frozen source
without reconciling those writes would lose data.

Infrastructure image upgrades are an explicit maintenance task: drain the app,
back up both data stores, verify compatibility, and recreate only the intended
service. PostgreSQL major upgrades require pg_dump/pg_restore or pg_upgrade;
changing the image major version against the same volume is not an upgrade.
Retain the previous release/image until the new release has been verified.

## Validation

`npm test` checks application behavior and worker resource shutdown ordering.
The container integration job builds the pinned native solver and exercises
fresh database migrations, frontend prefix/deep-link/asset routing, Caddy
configuration, authentication, two real FET workers,
SSE over Redis, cross-container cancellation, and restart persistence. Its
`deploy/smoke.mjs` deliberately writes/promotes a test user and creates jobs;
run it only against a disposable stack with `FET_SMOKE_ALLOW_WRITE=yes`.

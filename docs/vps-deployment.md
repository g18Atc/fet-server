# Self-hosted VPS deployment

Target: `161.97.151.84`, with API base URL
`https://group18atc.duckdns.org/fet/api`.

The runtime runs entirely on the VPS: PostgreSQL 17, BSD-licensed Redis 7.2,
Express API, independent BullMQ/native FET workers, and optionally Caddy for TLS.
There are no Neon, Upstash, Render, Infisical, paid Redis, or hosted registry
requirements at runtime. Images and the pinned solver archive are downloaded
during provisioning/build. Woodpecker builds the app on the VPS over SSH.
The frontend has its own repository and is not bundled here; point its API base
URL at the address above. Existing frontend origins remain configurable via CORS.

## 1. Inspect the VPS and provision prerequisites

Use a Linux **amd64/x86_64** host with Docker Engine, Docker Compose >= 2.24,
Git, Bash, and `flock` (util-linux). The FET binary is Linux amd64 only.
Follow the [Docker Engine installation guide](https://docs.docker.com/engine/install/)
for the VPS distribution. Run `bash deploy/preflight.sh` on the VPS before setup.
Start with two worker replicas at concurrency 1 on a host with at least two
available CPUs and sufficient memory for two simultaneous timetable solves;
reduce `WORKER_REPLICAS` to 1 on a small or shared host. Watch memory during a
representative large solve before increasing parallelism.

The supplied VPS login is `root` on SSH port `22`; set Woodpecker's
`vps_ssh_user=root` and `vps_ssh_port=22` if using that account. You will run
the host setup and migration over PuTTY. The SSH deployment user needs Docker
access and write access to `/opt/fet`.
Create `/opt/fet/{shared,releases,incoming,backups}` owned by that account,
with mode 700 on `shared` and `backups`. Do not change existing VPS applications
or reverse proxy configuration until its current routing has been inspected.

Check DNS with `getent ahostsv4 group18atc.duckdns.org`; it must resolve to
`161.97.151.84`. Allow inbound 80/443 for the proxy and the chosen SSH port.
Never publish PostgreSQL 5432 or Redis 6379: this Compose file keeps both on the
Docker network. The API is bound to host loopback port 3100 only.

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

Set `CORS_ORIGINS` to exact frontend origins. `AUTH_COOKIE_SAMESITE=none`
supports the existing cross-origin frontends with secure cookies. If the
frontend is later served at the same origin, `lax` can be used. For cross-origin
clients that block third-party cookies, use the existing bearer token flow.

## 3. Configure HTTPS routing

Choose one ingress arrangement, after inspecting the existing listener:

* **Existing host Caddy:** leave `COMPOSE_PROFILES` empty. Copy the two `@fetApi`
  and `@fetHealth` handles from `deploy/Caddyfile` into the existing
  `group18atc.duckdns.org` site block, changing the upstream to
  `127.0.0.1:3100`. Preserve other applications' handles. Validate the complete
  configuration and reload the existing Caddy service.
* **Existing host Nginx:** leave `COMPOSE_PROFILES` empty and add the following
  location to the existing TLS server block. Preserve its certificate setup.
* **Existing container proxy:** leave `COMPOSE_PROFILES` empty and set
  `FET_PROXY_NETWORK` to that proxy's existing Docker network name. The deploy
  script adds `deploy/compose.proxy.yaml`, connecting only the API to that
  network under alias `fet-api`. Use `fet-api:3000` as the proxy upstream;
  `127.0.0.1:3100` cannot reach the host from inside a proxy container. Add the
  same `/fet` prefix stripping and unbuffered SSE routing to its current config.
* **This stack owns ports 80/443:** set `COMPOSE_PROFILES=edge`. The supplied
  Caddy container obtains/renews certificates and stores its state in volumes.
  Do not enable this while another proxy is bound to those ports.

```nginx
location ~ ^/fet/(api(?:/.*)?|health(?:/ready)?)$ {
    rewrite ^/fet/(.*)$ /$1 break;
    proxy_pass http://127.0.0.1:3100;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header Connection "";
    proxy_buffering off;
    proxy_read_timeout 660s;
    client_max_body_size 10m;
}
```

Only `/fet` is stripped: `/fet/api/projects` becomes `/api/projects`, and
`/fet/health/ready` becomes `/health/ready`. SSE is unbuffered. `/metrics` stays
private on loopback/Docker networking. The bare `/fet/api` returns the API
directory. It describes internal `/api/...` paths; external clients prepend
`/fet`. Caddy's built-in automatic certificate renewal requires the hostname
to keep pointing at this VPS; renew the DuckDNS record as needed.

## 4. Migrate existing data once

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
   history. Source PostgreSQL must be <=17 for the supplied pg_dump 17 client;
   check `SHOW server_version` and adjust the client/target together if needed.
4. Run:

   ```bash
   bash deploy/migrate-data.sh --source-quiesced /secure/path/source.env
   ```

   This starts only local PostgreSQL/Redis, refuses a nonempty destination,
   makes a custom-format source backup, restores transactionally without old
   cloud ownership/privileges, and refuses to proceed with unfinished job rows.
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
git clone --branch develop https://github.com/ronaldgosso/fet-server.git /opt/fet/source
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

Activate the repository in Woodpecker. It discovers `.woodpecker.yaml`.
Configure these repository secrets, restricted to **push** events on trusted
`develop` commits (never grant deployment secrets to pull requests):

| Secret | Value |
| --- | --- |
| `vps_ssh_key` | Dedicated private deployment key; install its public key on the VPS |
| `vps_known_hosts` | Verified OpenSSH known_hosts entry for the VPS (include `[161.97.151.84]:PORT` for nonstandard ports) |
| `vps_ssh_user` | Deployment SSH username |
| `vps_ssh_port` | SSH port, normally `22` |

Verify the SSH host fingerprint through the VPS console or an already trusted
connection before saving known_hosts. The pipeline enforces host-key checking;
it does not trust a fresh ssh-keyscan result. Database/Redis/JWT secrets stay
in the VPS environment file and are not uploaded by CI.

PR events run tests only. A push/merge to `develop` runs tests, copies exactly
that commit via SSH/SCP, and invokes the VPS deployment script. Adding the
repository alone does not deploy. CI needs outbound SSH access to the VPS.
No Docker socket or privileged Woodpecker plugin is needed in the agent.
CircleCI's `vps-integration` machine job verifies the real container stack on a
disposable Linux runner; it never deploys or receives VPS credentials. A matching
GitHub `VPS Integration` workflow is available if Actions is enabled later;
Actions was disabled in this repository when this change was prepared.

## 6. Verify and operate

```bash
cd /opt/fet/current
docker compose --env-file /opt/fet/shared/.env.vps -p fet ps
curl --fail https://group18atc.duckdns.org/fet/api
curl --fail https://group18atc.duckdns.org/fet/health/ready
docker compose --env-file /opt/fet/shared/.env.vps -p fet logs --tail=100 api worker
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
fresh database migrations, Caddy routing, authentication, two real FET workers,
SSE over Redis, cross-container cancellation, and restart persistence. Its
`deploy/smoke.mjs` deliberately writes/promotes a test user and creates jobs;
run it only against a disposable stack with `FET_SMOKE_ALLOW_WRITE=yes`.

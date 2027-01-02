# Deploy FET frontend and API from main

Reuse Woodpecker at https://161.97.151.84 and its existing Docker agent. There
are two independent repositories and pipelines:

| Repository | Merge target | Result |
| --- | --- | --- |
| `g18Atc/fet-server` | `main` | Test, build API image, drain workers, back up PostgreSQL, migrate, restart API/workers/web |
| `g18Atc/fet-frontend` | `main` | Test, build Vite for `/fet/`, upload static assets, atomically publish |

Both pipelines trigger only on push or merge to `main` (pull requests and
`develop` pushes do not trigger Woodpecker). A merge to `main` produces the
push event that verifies and deploys; direct pushes to `main` also deploy. Use
GitHub branch protection to require PR review if merges must be the only
production trigger.

## One-time setup in PuTTY

Keep the existing ODE project, Caddy routes, and FET database volumes. Do not
bootstrap, reseed, restore, or recreate Redis/PostgreSQL for CI activation.
The existing VPS must already serve these URLs:

- https://group18atc.duckdns.org/fet/
- https://group18atc.duckdns.org/fet/health/ready

Check the deployment environment without printing its secrets:

```bash
test -s /opt/fet/shared/.env.vps
grep -E '^(WORKER_REPLICAS|WORKER_CONCURRENCY|FET_PROXY_NETWORK)=' /opt/fet/shared/.env.vps
readlink -f /opt/fet/current
readlink -f /opt/fet/frontend/current
```

Use `WORKER_REPLICAS=2`, `WORKER_CONCURRENCY=1`, and
`FET_PROXY_NETWORK=fet_ingress` for the current deployment. Preserve all existing
database, Redis, and JWT secrets. The API must have a previous immutable release
at `/opt/fet/current` for application rollback. After confirming the current
installation is healthy, enable the backend deployment gate:

```bash
touch /opt/fet/shared/deploy-enabled
chmod 600 /opt/fet/shared/deploy-enabled
```

Both repositories now belong to `g18Atc`. If that owner is not already allowed, edit
`/root/ode_platform/de_solver/.env` so `WOODPECKER_REPO_OWNERS` includes
`g18Atc`, preserving other owners. Only after an allowlist edit, recreate the CI server:

```bash
cd /root/ode_platform/de_solver
docker compose --env-file .env -p de_solver \
  -f docker-compose.yml -f docker-compose.woodpecker.yml \
  -f /opt/fet/shared/ode-compose.fet.yaml \
  up -d --no-deps woodpecker-server
```

## Enable both repositories in Woodpecker

Sign in at https://161.97.151.84, refresh the repository list, and activate both
repositories. Grant the GitHub OAuth app access to the private frontend if it
does not appear. Use `.woodpecker.yml` as each configuration path. Set each
repository workflow limit to **1**; keep the existing agent's one-workflow limit.

Add these secrets separately to **both** repositories, allowed for **push**
events only. The values can reuse ODE's already working SSH credentials.

| Secret | Value |
| --- | --- |
| `vps_host` | `161.97.151.84` |
| `vps_user` | `root` |
| `vps_ssh_port` | `22` |
| `vps_project_dir` | `/opt/fet` (release root, not `/opt/fet/source` or ODE's directory) |
| `vps_ssh_key` | Complete unencrypted OpenSSH private key already authorized on the VPS |
| `vps_known_hosts` | Verified VPS host-key entry |

Obtain the known-hosts line from your trusted PuTTY session:

```bash
ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub
printf '161.97.151.84 %s\n' "$(cut -d ' ' -f 1,2 /etc/ssh/ssh_host_ed25519_key.pub)"
```

Paste private keys directly into Woodpecker, preserving newlines. Never use the
public `.pub` file or a PuTTY `.ppk` file as `vps_ssh_key`. No database password,
Redis password, or JWT secret belongs in the frontend build. Its API URLs are
public configuration already set in the workflow.

## Release and verify

Merge the CI changes through `develop`, then promote each repository to `main`
with a release PR. Ensure the complete existing self-hosted backend deployment
changes reach `main` together with this workflow. Activate Woodpecker and save
secrets before merging the release PRs. Deploy compatible backend changes first
when a frontend release needs new API behavior.

The backend pipeline sends its exact Git archive rather than pulling the VPS
source checkout. The frontend pipeline sends built assets and its publisher;
it does not depend on `/opt/fet/frontend-source` or that checkout's GitHub key.
Both skip stale commits when `main` has already advanced. A failed test/build
prevents the deployment step. The backend uses its existing deployment lock and
preserves PostgreSQL/Redis volumes; the frontend uses a separate publication lock.
Backend deployment has a maintenance window while jobs drain and migrations run.
Application rollback retains the migrated schema; it does not undo migrations.

After the pipelines finish:

```bash
curl -fsS https://group18atc.duckdns.org/fet/health/ready
curl -fsS -o /dev/null https://group18atc.duckdns.org/fet/
curl -fsS -o /dev/null https://group18atc.duckdns.org/fet/college-logo.webp
docker ps --filter label=com.docker.compose.project=fet
```

Hard-refresh, sign in, open an existing project, and generate a small timetable
to verify workers and live progress. HTTP smoke checks do not verify browser
authentication. Disable any other CI production deploy trigger before enabling
Woodpecker so two systems cannot deploy the same application concurrently.
CircleCI configuration is removed from both FET repositories, and ODE already
has no CircleCI configuration. Woodpecker performs backend tests/OpenAPI checks
and frontend lint, types, core tests, unit coverage, API synchronization, build,
and bundle-budget checks. Browser E2E remains an explicit local check using
`npm run test:e2e`; the production agent does not run the destructive disposable
Docker integration test. Cloudflare previews are no longer published by CircleCI.
Complete [account-side disconnection](circleci-removal.md) in CircleCI/GitHub.

The frontend pipeline source is also supplied in `deploy/frontend-ci/` for
reference. Its files belong at the frontend repository root, with scripts under
`scripts/ci/`. Router and static-asset paths must support Vite's `/fet/` base.

References: [Woodpecker workflow syntax](https://woodpecker-ci.org/docs/usage/workflow-syntax)
and [secret event filters](https://woodpecker-ci.org/docs/usage/secrets#events-filter).

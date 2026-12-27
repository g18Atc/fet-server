# Shared VPS monitoring with Uptime Kuma

Dashboard: **https://group18atc-monitor.duckdns.org** after completing setup.
Register that DuckDNS hostname and point its A record to **161.97.151.84**.
In DuckDNS's subdomain field type only `group18atc-monitor`, using an ASCII
hyphen. Do not enter a scheme, `.duckdns.org`, a slash, or whitespace. DuckDNS
adds the suffix automatically. Confirm with
`getent ahostsv4 group18atc-monitor.duckdns.org` before enabling HTTPS.
Remove an AAAA record unless the VPS serves that IPv6 address correctly.

The independent Compose project `vps-monitoring` lives in
`/opt/monitoring/uptime-kuma`. Uptime Kuma 2.5.13 stores its database in the
named volume `vps-monitoring_kuma-data`. It joins `fet_ingress` for Caddy access;
host port 3102 binds only to loopback. Application releases do not restart it.
The existing Caddy provides HTTPS and WebSocket forwarding. Kuma does not
support hosting under a URL prefix such as `/monitoring/`.

## 1. Install privately from PuTTY

Run as root in your existing trusted PuTTY session. Docker, Compose, and the
existing FET ingress network must already be available. Extract only the
monitoring bundle from the reviewed `develop` branch:

```bash
(
  set -euo pipefail
  git -C /opt/fet/source fetch origin develop
  install -d -m 0750 /opt/monitoring/source
  git -C /opt/fet/source archive origin/develop deploy/monitoring |
    tar -x -C /opt/monitoring/source
  bash /opt/monitoring/source/deploy/monitoring/install.sh
)
```

This uses the existing source checkout's GitHub credentials without changing
its branch. For a production-only source, use `main` after promoting these
changes to it. The installer saves timestamped copies of changed configuration files
on repeat runs and preserves the database volume. Review local configuration
changes before reinstalling. It does not expose the first-account setup page.

## 2. Create the administrator through a PuTTY tunnel

In your connected PuTTY window, open **Change Settings → Connection → SSH →
Tunnels**. Set:

- Source port: `3102`
- Destination: `127.0.0.1:3102`
- Type: **Local**, then **Add → Apply**

Keep the SSH session open and visit **http://127.0.0.1:3102** on your computer.
Complete the database setup if prompted (SQLite is sufficient for this VPS),
then create your own administrator username and strong password. Do not reuse
the FET test account passwords. Keep authentication enabled.

## 3. Add the configured health checks

In PuTTY:

```bash
bash /opt/monitoring/uptime-kuma/seed-monitors.sh
```

Enter the Kuma admin username, hidden password, and current 2FA code if enabled.
The script sends credentials through stdin inside the container, does not store
them in configuration, and does not print login tokens. It uses the Socket.IO
events from the pinned release, not direct database edits. Rerunning preserves
existing monitor settings and notifications and skips matching monitors.

| Monitor | URL | Expected HTTP status |
| --- | --- | --- |
| FET frontend | `https://group18atc.duckdns.org/fet/` | 200 |
| FET API dependencies | `https://group18atc.duckdns.org/fet/health/ready` | 200 |
| ODE frontend | `https://group18atc.duckdns.org/ode/` | 200 |
| ODE API | `https://group18atc.duckdns.org/ode/api/health` | 200 |
| Woodpecker server | `https://161.97.151.84/healthz` | 204 |

Each check runs every 60 seconds, uses a 20-second request timeout, and retries
twice before reporting down. HTTPS certificate verification stays enabled.
These are availability checks: frontend checks do not execute JavaScript or
authenticate, and FET readiness does not prove a worker can complete a job.
No Docker socket or database/Redis credentials are mounted into monitoring.

## 4. Enable public HTTPS after creating the admin

After DNS points to the VPS and the monitor seeder succeeds:

```bash
bash /opt/monitoring/uptime-kuma/enable-https.sh
```

This checks DNS, validates the complete Caddy configuration, and recreates only
ODE's `caddy` service with an additional read-only site configuration. Expect a
brief gateway interruption during the container recreation. FET and ODE
application/database containers are left running. Wait for certificate issuance:

```bash
curl -fsS -o /dev/null https://group18atc-monitor.duckdns.org/
curl -fsS https://group18atc.duckdns.org/fet/health/ready
curl -fsS https://group18atc.duckdns.org/ode/api/health
curl -fsS -o /dev/null https://161.97.151.84/healthz
```

Sign in to https://group18atc-monitor.duckdns.org. Under **Settings →
Notifications**, configure your preferred notification channel and send its
test notification. Select it on all five monitors; seeding creates no external
notification credentials. Enable 2FA for the administrator. Leave any public
status page uncreated unless you want to share service availability publicly.


## Woodpecker short-lived IP certificate alerts

Woodpecker uses a publicly trusted Let's Encrypt IP certificate. IP certificates
use the `shortlived` profile and last 160 hours (about six days). Caddy renews
them automatically. Kuma's ordinary certificate-expiry day thresholds can
therefore send an alert immediately after issuance or renewal.

For the existing monitor, sign in to
https://group18atc-monitor.duckdns.org/, open **Woodpecker server health**,
select **Edit**, and uncheck **Certificate Expiry Notification**. Keep
**Ignore TLS/SSL error for HTTPS websites** unchecked, the HTTPS health URL,
HTTP 204 acceptance, and its notification channel enabled. Save the monitor.
An expired or invalid certificate will still result in a failed health check
and a down alert after the configured retries. Other monitors retain their
certificate-expiry notifications. The monitor seeder preserves existing settings,
so this one-time edit is needed for an already installed Kuma instance.

Verify certificate validity and renewal from PuTTY:

```bash
curl -fsS -o /dev/null -w 'Woodpecker HTTP %{http_code}\n' https://161.97.151.84/healthz
openssl s_client -connect 161.97.151.84:443 -verify_ip 161.97.151.84 \
  -verify_return_error </dev/null 2>/dev/null | openssl x509 -noout -issuer -dates
docker logs --since 72h de_solver-caddy-1 2>&1 | grep -Ei 'renew|certificate|acme' | tail -n 60
```

Expect HTTP 204 and a valid certificate. If the certificate approaches expiry
without renewal, investigate Caddy's ACME logs and TCP 80/443 reachability.
Keep the existing TLS volume and `shortlived` profile.

References: [IP certificate lifetime](https://letsencrypt.org/2026/01/15/6day-and-ip-general-availability)
and [Caddy automatic renewal](https://caddyserver.com/docs/automatic-https).

## Routine operations and backup

```bash
cd /opt/monitoring/uptime-kuma
docker compose -p vps-monitoring ps
docker compose -p vps-monitoring logs --tail=100 uptime-kuma
bash backup.sh
```

The backup briefly stops Kuma to capture a consistent copy of its complete data
volume and restarts it even if archiving fails. Backups are stored under
`/opt/monitoring/uptime-kuma/backups`; copy them off the VPS using WinSCP.
They include authentication data and any notification credentials you add.
Keep the named volume when updating; do not run `down -v`.

For future **ODE Caddy** maintenance, retain all four Compose files. Omitting
the monitoring overlay during recreation removes the dashboard route:

```bash
cd /root/ode_platform/de_solver
docker compose --env-file .env -p de_solver \
  -f docker-compose.yml -f docker-compose.woodpecker.yml \
  -f /opt/fet/shared/ode-compose.fet.yaml \
  -f /opt/monitoring/uptime-kuma/compose.caddy.yaml \
  up -d --no-deps caddy
```

For image upgrades, back up first, review the release notes, explicitly update
the pinned image, pull, and recreate only the monitoring service. Check the
dashboard, monitor history, notifications, and gateway afterward. It is not
updated by FET's application deployment pipeline.

If the dashboard gives 502, check Kuma's health and whether Caddy is connected
to `fet_ingress`. If there is a certificate failure, check DNS and public ports
80/443; do not disable TLS verification in monitors. If a health monitor is down,
open its latest heartbeat for the response/error before changing its target.

Monitoring on this VPS cannot notify while the entire VPS is offline; detecting
that requires a check on another machine. Additional projects can be added with
**Add New Monitor → HTTP(s)** without modifying FET's application code.

References: [official installation](https://github.com/louislam/uptime-kuma),
[reverse proxy requirements](https://github.com/louislam/uptime-kuma/wiki/Reverse-Proxy),
and [pinned release 2.5.13](https://github.com/louislam/uptime-kuma/releases/tag/2.5.13).

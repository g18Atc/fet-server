#!/usr/bin/env sh
# Woodpecker provides these secrets only to the deploy step on main pushes.
set -eu
[ "${CI_PIPELINE_EVENT:-}" = push ] && [ "${CI_COMMIT_BRANCH:-}" = main ] || {
  echo 'Deployment requires a push to main' >&2
  exit 1
}
umask 077
: "${VPS_SSH_KEY:?Set the vps_ssh_key Woodpecker secret}"
: "${VPS_KNOWN_HOSTS:?Set the verified vps_known_hosts Woodpecker secret}"
VPS_HOST=${VPS_HOST:-161.97.151.84}
VPS_USER=${VPS_USER:-root}
VPS_PROJECT_DIR=${VPS_PROJECT_DIR:-/opt/fet}
: "${CI_COMMIT_SHA:?Missing commit SHA}"
VPS_SSH_PORT=${VPS_SSH_PORT:-22}
case "$CI_COMMIT_SHA" in *[!a-f0-9]*|'') exit 1 ;; esac
[ "${#CI_COMMIT_SHA}" -eq 40 ] || exit 1
case "$VPS_USER" in *[!a-zA-Z0-9_-]*|'') exit 1 ;; esac
case "$VPS_HOST" in *[!a-zA-Z0-9.-]*|'') exit 1 ;; esac
case "$VPS_PROJECT_DIR" in /*) ;; *) echo 'VPS_PROJECT_DIR must be absolute' >&2; exit 1 ;; esac
case "$VPS_PROJECT_DIR" in /|*/../*|*/..|*/./*|*/.|*[!a-zA-Z0-9_./-]*) echo 'Invalid VPS_PROJECT_DIR' >&2; exit 1 ;; esac
case "$VPS_SSH_PORT" in *[!0-9]*|'') exit 1 ;; esac
ssh_dir=$(mktemp -d)
trap 'rm -rf -- "$ssh_dir/bundle"; rm -f "$ssh_dir/key" "$ssh_dir/known_hosts" "$ssh_dir/release.tar.gz"; rmdir "$ssh_dir"' EXIT HUP INT TERM
# Reuse ODE's CRLF normalization and fail before SSH if PuTTY/Windows pasted a malformed key.
printf '%s\n' "$VPS_SSH_KEY" | tr -d '\r' > "$ssh_dir/key"
if ! ssh-keygen -y -P '' -f "$ssh_dir/key" >/dev/null 2>&1; then
  echo 'Invalid vps_ssh_key: paste the complete unencrypted OpenSSH private key with real line breaks, not a PuTTY .ppk file or a public key.' >&2
  exit 1
fi
printf '%s\n' "$VPS_KNOWN_HOSTS" | tr -d '\r' > "$ssh_dir/known_hosts"
ssh_vps() {
  ssh -i "$ssh_dir/key" -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=20 \
    -o StrictHostKeyChecking=yes -o "UserKnownHostsFile=$ssh_dir/known_hosts" \
    -p "$VPS_SSH_PORT" "$VPS_USER@$VPS_HOST" "$@"
}
# Like ODE, never deploy a delayed push once the deployment branch has advanced.
remote_tip=$(git ls-remote origin refs/heads/main)
tip=$(printf '%s\n' "$remote_tip" | cut -f1)
if [ "$tip" != "$CI_COMMIT_SHA" ]; then
  echo 'Skipping deployment: main has moved past this pipeline'
  exit 0
fi
[ -f dist/index.html ] && [ -d dist/assets ] || { echo 'Build dist first' >&2; exit 1; }
mkdir "$ssh_dir/bundle"
cp -R dist "$ssh_dir/bundle/dist"
cp scripts/ci/publish-frontend.sh "$ssh_dir/bundle/"
tar -czf "$ssh_dir/release.tar.gz" -C "$ssh_dir/bundle" .
ssh_vps "mkdir -p $VPS_PROJECT_DIR/frontend-incoming"
scp -i "$ssh_dir/key" -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=20 \
  -o StrictHostKeyChecking=yes -o "UserKnownHostsFile=$ssh_dir/known_hosts" \
  -P "$VPS_SSH_PORT" "$ssh_dir/release.tar.gz" "$VPS_USER@$VPS_HOST:$VPS_PROJECT_DIR/frontend-incoming/$CI_COMMIT_SHA.tar.gz"
ssh_vps sh -s -- "$CI_COMMIT_SHA" "$VPS_PROJECT_DIR" <<'REMOTE'
set -eu
revision=$1
VPS_PROJECT_DIR=$2
export VPS_PROJECT_DIR
staging=$(mktemp -d "$VPS_PROJECT_DIR/frontend-incoming/.publish-XXXXXX")
trap 'rm -rf -- "$staging"' EXIT HUP INT TERM
tar -xzf "$VPS_PROJECT_DIR/frontend-incoming/$revision.tar.gz" -C "$staging"
bash "$staging/publish-frontend.sh" "$staging/dist" "$revision"
# Verify both the SPA and API through the existing HTTPS gateway.
curl --fail --silent --show-error https://group18atc.duckdns.org/fet/ >/dev/null
curl --fail --silent --show-error https://group18atc.duckdns.org/fet/health/ready
REMOTE

#!/usr/bin/env sh
# Woodpecker provides these secrets only to the deploy step on develop pushes.
set -eu
umask 077
: "${VPS_SSH_KEY:?Set the vps_ssh_key Woodpecker secret}"
: "${VPS_KNOWN_HOSTS:?Set the verified vps_known_hosts Woodpecker secret}"
: "${VPS_SSH_USER:?Set the vps_ssh_user Woodpecker secret}"
: "${CI_COMMIT_SHA:?Missing commit SHA}"
VPS_SSH_PORT=${VPS_SSH_PORT:-22}
case "$CI_COMMIT_SHA" in *[!a-f0-9]*|'') exit 1 ;; esac
[ "${#CI_COMMIT_SHA}" -eq 40 ] || exit 1
case "$VPS_SSH_USER" in *[!a-zA-Z0-9_-]*|'') exit 1 ;; esac
case "$VPS_SSH_PORT" in *[!0-9]*|'') exit 1 ;; esac
mkdir -p "$HOME/.ssh"
printf '%s\n' "$VPS_SSH_KEY" > "$HOME/.ssh/id_ed25519"
printf '%s\n' "$VPS_KNOWN_HOSTS" > "$HOME/.ssh/known_hosts"
chmod 600 "$HOME/.ssh/id_ed25519" "$HOME/.ssh/known_hosts"
trap 'rm -f "$HOME/.ssh/id_ed25519" /tmp/fet-release.tar.gz' EXIT
target="$VPS_SSH_USER@161.97.151.84"
git archive --format=tar.gz --output=/tmp/fet-release.tar.gz "$CI_COMMIT_SHA"
ssh -o BatchMode=yes -o StrictHostKeyChecking=yes -p "$VPS_SSH_PORT" "$target" 'mkdir -p /opt/fet/incoming /opt/fet/releases'
scp -o BatchMode=yes -o StrictHostKeyChecking=yes -P "$VPS_SSH_PORT" /tmp/fet-release.tar.gz "$target:/opt/fet/incoming/$CI_COMMIT_SHA.tar.gz"
ssh -o BatchMode=yes -o StrictHostKeyChecking=yes -p "$VPS_SSH_PORT" "$target" sh -s -- "$CI_COMMIT_SHA" <<'REMOTE'
set -eu
revision=$1
release=/opt/fet/releases/$revision
if [ ! -d "$release" ]; then
  staging=$(mktemp -d /opt/fet/releases/.incoming-XXXXXX)
  tar -xzf "/opt/fet/incoming/$revision.tar.gz" -C "$staging"
  mv -T "$staging" "$release"
fi
cd "$release"
exec bash deploy/deploy.sh "$revision"
REMOTE

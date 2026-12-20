#!/usr/bin/env bash
# Publish an already built frontend; never runs against source code or cloud services.
set -Eeuo pipefail
source_dir=$(realpath -- "${1:?Pass the built frontend dist directory}")
revision=${2:?Pass the frontend Git commit SHA}
[[ $revision =~ ^[a-f0-9]{40}$ ]] || { echo 'Invalid frontend commit SHA' >&2; exit 1; }
[[ -f $source_dir/index.html && -d $source_dir/assets ]] || { echo 'Expected a built Vite dist with index.html and assets' >&2; exit 1; }
grep -Fq '/fet/assets/' "$source_dir/index.html" || { echo 'Build the frontend with --base=/fet/ before publishing' >&2; exit 1; }
if grep -Eq '(href|src)="/(assets|img|favicon)' "$source_dir/index.html"; then
  echo 'Frontend index still references root assets; apply frontend-prefix.patch and rebuild' >&2
  exit 1
fi
if [[ -n $(find "$source_dir" -type l -print -quit) ]]; then
  echo 'Refusing symlinks in a public frontend build' >&2
  exit 1
fi
root=${VPS_PROJECT_DIR:-/opt/fet}
frontend_dir=$(realpath -m -- "${FET_FRONTEND_DIR:-$root/frontend}")
install -d -m 0755 "$frontend_dir/releases"
exec 9>"$frontend_dir/publish.lock"
flock -w 60 9
release="$frontend_dir/releases/$revision"
if [[ ! -d $release ]]; then
  staging=$(mktemp -d "$frontend_dir/.incoming-XXXXXX")
  cp -R "$source_dir/." "$staging/"
  chmod -R a+rX "$staging"
  mv -T "$staging" "$release"
fi
[[ -f $release/index.html ]] || { echo 'Incomplete frontend release' >&2; exit 1; }
ln -sfn "releases/$revision" "$frontend_dir/current.next"
mv -Tf "$frontend_dir/current.next" "$frontend_dir/current"
echo "Published frontend $revision at https://group18atc.duckdns.org/fet/"

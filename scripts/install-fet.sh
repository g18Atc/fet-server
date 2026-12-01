#!/usr/bin/env bash
set -euo pipefail

mkdir -p fet-engine
if [[ -x "fet-engine/bin/fet-cl" ]]; then
  echo "fet-cl already installed."
  exit 0
fi

BASE_URL="https://lalescu.ro/liviu/fet/download/bin/"
HTML="$(curl -fsSL --retry 3 --retry-delay 2 "$BASE_URL")"
ARCHIVE="$(printf '%s\n' "$HTML" | grep -oE 'fet-[0-9]+\.[0-9]+\.[0-9]+-bin\.tar\.xz' | sort -V | tail -n 1 || true)"

if [[ -z "$ARCHIVE" ]]; then
  echo "Failed to detect FET Linux binary archive from $BASE_URL." >&2
  exit 1
fi

echo "Downloading $ARCHIVE..."
curl -fsSL --retry 3 --retry-delay 2 "${BASE_URL}${ARCHIVE}" -o fet.tar.xz
trap 'rm -f fet.tar.xz' EXIT

if command -v xz >/dev/null 2>&1; then
  echo "Extracting $ARCHIVE with tar + xz..."
  tar -xJf fet.tar.xz --strip-components=1 -C fet-engine
elif command -v python3 >/dev/null 2>&1; then
  echo "xz not found; extracting $ARCHIVE with python3 tarfile/lzma..."
  python3 - <<'PY'
import os
import tarfile

dest = os.path.realpath("fet-engine")

with tarfile.open("fet.tar.xz", mode="r:xz") as tar:
    for member in tar.getmembers():
        clean = member.name.lstrip("./")
        parts = clean.split("/", 1)
        if len(parts) < 2 or not parts[1]:
            continue
        member.name = parts[1]
        if member.islnk():
            link_parts = member.linkname.lstrip("./").split("/", 1)
            if len(link_parts) == 2 and link_parts[1]:
                member.linkname = link_parts[1]
        target = os.path.realpath(os.path.join(dest, member.name))
        if target != dest and not target.startswith(dest + os.sep):
            raise RuntimeError(f"Unsafe tar path: {member.name}")
        tar.extract(member, path=dest)
PY
else
  echo "Error: neither xz nor python3 is available to extract .tar.xz archives." >&2
  exit 1
fi

if [[ ! -f "fet-engine/bin/fet-cl" ]]; then
  echo "Error: fet-engine/bin/fet-cl not found after extraction." >&2
  exit 1
fi

chmod +x fet-engine/bin/fet-cl
echo "fet-cl ready at ./fet-engine/bin/fet-cl"

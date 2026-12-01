#!/usr/bin/env bash
set -euo pipefail

mkdir -p fet-engine
if [[ -x "fet-engine/bin/fet-cl" ]]; then
  echo "fet-cl already installed."
  exit 0
fi

BASE_URL="https://lalescu.ro/liviu/fet/download/bin/"
FALLBACK_ARCHIVE="fet-7.14.0-bin.tar.xz"
USER_AGENT="fet-server-installer/1.0"

CANDIDATE_URLS=()

if [[ -n "${FET_ARCHIVE_URL:-}" ]]; then
  CANDIDATE_URLS+=("${FET_ARCHIVE_URL}")
elif [[ -n "${FET_VERSION:-}" ]]; then
  CANDIDATE_URLS+=(
    "${BASE_URL}fet-${FET_VERSION}-bin.tar.xz"
    "${BASE_URL}old/fet-${FET_VERSION}-bin.tar.xz"
  )
else
  HTML="$(curl --proto '=https' --proto-redir '=https' --tlsv1.2 -fsSL -A "${USER_AGENT}" --retry 3 --retry-delay 2 "${BASE_URL}" || true)"
  ARCHIVE="$(printf '%s\n' "${HTML}" | grep -oE 'fet-[0-9]+\.[0-9]+\.[0-9]+-bin\.tar\.xz' | awk '!seen[$0]++' | tail -n 1 || true)"

  if [[ -n "${ARCHIVE}" ]]; then
    CANDIDATE_URLS+=("${BASE_URL}${ARCHIVE}")
  else
    echo "Warning: Could not auto-detect FET archive from ${BASE_URL}; falling back to ${FALLBACK_ARCHIVE}." >&2
    CANDIDATE_URLS+=(
      "${BASE_URL}${FALLBACK_ARCHIVE}"
      "${BASE_URL}old/${FALLBACK_ARCHIVE}"
    )
  fi
fi

trap 'rm -f fet.tar.xz' EXIT

DOWNLOADED=0
for url in "${CANDIDATE_URLS[@]}"; do
  echo "Downloading ${url}..."
  if curl --proto '=https' --proto-redir '=https' --tlsv1.2 -fsSL -A "${USER_AGENT}" --retry 3 --retry-delay 2 "${url}" -o fet.tar.xz; then
    DOWNLOADED=1
    break
  fi
done

if [[ "${DOWNLOADED}" -ne 1 ]]; then
  echo "Failed to download FET Linux binary archive from: ${CANDIDATE_URLS[*]}" >&2
  exit 1
fi

if command -v xz >/dev/null 2>&1; then
  echo "Extracting archive with tar + xz..."
  tar -xJf fet.tar.xz --strip-components=1 -C fet-engine
elif command -v python3 >/dev/null 2>&1; then
  echo "xz not found; extracting archive with python3 tarfile/lzma..."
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

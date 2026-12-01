#!/usr/bin/env bash
set -euo pipefail

mkdir -p fet-engine
if [[ -x "fet-engine/bin/fet-cl" ]]; then
  echo "fet-cl already installed."
  exit 0
fi

BASE_URL="https://lalescu.ro/liviu/fet/download/bin/"
FALLBACK_ARCHIVE="fet-7.14.0-bin.tar.xz"
CACHE_DIR="${XDG_CACHE_HOME:-${HOME:-/tmp}/.cache}/fet"
ARCHIVE_PATH="fet.tar.xz"

trap 'rm -f "${ARCHIVE_PATH}"' EXIT

is_valid_xz() {
  local file="$1"
  [[ -s "${file}" ]] || return 1

  local magic
  magic="$(od -An -tx1 -N6 "${file}" 2>/dev/null | tr -d ' \n' || true)"
  [[ "${magic}" == "fd377a585a00" ]] || return 1

  if command -v xz >/dev/null 2>&1; then
    xz -t "${file}" >/dev/null 2>&1 || return 1
  fi
  return 0
}

use_cached_archive() {
  local target_name="${1:-}"
  [[ -d "${CACHE_DIR}" ]] || return 1

  local cached=""
  if [[ -n "${target_name}" ]]; then
    if [[ -f "${CACHE_DIR}/${target_name}" ]] && is_valid_xz "${CACHE_DIR}/${target_name}"; then
      cached="${CACHE_DIR}/${target_name}"
    fi
  else
    for candidate in "${CACHE_DIR}"/fet-*-bin.tar.xz; do
      if [[ -f "${candidate}" ]] && is_valid_xz "${candidate}"; then
        cached="${candidate}"
      fi
    done
  fi

  if [[ -n "${cached}" ]]; then
    echo "Using cached FET archive: ${cached}"
    cp "${cached}" "${ARCHIVE_PATH}"
    return 0
  fi
  return 1
}

CANDIDATE_URLS=()

if [[ -n "${FET_ARCHIVE_URL:-}" ]]; then
  CANDIDATE_URLS+=("${FET_ARCHIVE_URL}")
elif [[ -n "${FET_VERSION:-}" ]]; then
  TARGET_ARCHIVE="fet-${FET_VERSION}-bin.tar.xz"
  if ! use_cached_archive "${TARGET_ARCHIVE}"; then
    CANDIDATE_URLS+=(
      "${BASE_URL}${TARGET_ARCHIVE}"
      "${BASE_URL}old/${TARGET_ARCHIVE}"
      "https://www.timetabling.de/download/fet/${TARGET_ARCHIVE}"
    )
  fi
else
  if ! use_cached_archive; then
    HTML="$(curl --proto '=https' --proto-redir '=https' --tlsv1.2 -fsSL --retry 3 --retry-delay 2 "${BASE_URL}" || true)"
    ARCHIVE="$(printf '%s\n' "${HTML}" | grep -oE 'fet-[0-9]+\.[0-9]+\.[0-9]+-bin\.tar\.xz' | awk '!seen[$0]++' | tail -n 1 || true)"

    if [[ -n "${ARCHIVE}" ]]; then
      CANDIDATE_URLS+=(
        "${BASE_URL}${ARCHIVE}"
        "${BASE_URL}old/${ARCHIVE}"
        "https://www.timetabling.de/download/fet/${ARCHIVE}"
      )
    else
      echo "Warning: Could not auto-detect FET archive from ${BASE_URL}; falling back to ${FALLBACK_ARCHIVE}." >&2
    fi

    if [[ "${ARCHIVE:-}" != "${FALLBACK_ARCHIVE}" ]]; then
      CANDIDATE_URLS+=(
        "${BASE_URL}${FALLBACK_ARCHIVE}"
        "${BASE_URL}old/${FALLBACK_ARCHIVE}"
        "https://www.timetabling.de/download/fet/${FALLBACK_ARCHIVE}"
      )
    fi
  fi
fi

if [[ ! -f "${ARCHIVE_PATH}" ]]; then
  DOWNLOADED=0
  for url in "${CANDIDATE_URLS[@]}"; do
    for attempt in 1 2; do
      echo "Downloading ${url} (attempt ${attempt}/2)..."
      rm -f "${ARCHIVE_PATH}"
      META="$(curl --proto '=https' --proto-redir '=https' --tlsv1.2 -fsSL --retry 3 --retry-delay 2 -w 'HTTP %{http_code} (%{content_type})' "${url}" -o "${ARCHIVE_PATH}" 2>&1 || true)"

      if is_valid_xz "${ARCHIVE_PATH}"; then
        DOWNLOADED=1
        mkdir -p "${CACHE_DIR}" 2>/dev/null || true
        cp "${ARCHIVE_PATH}" "${CACHE_DIR}/$(basename "${url}")" 2>/dev/null || true
        break 2
      fi

      SIZE_BYTES=0
      if [[ -f "${ARCHIVE_PATH}" ]]; then
        SIZE_BYTES="$(wc -c < "${ARCHIVE_PATH}" | tr -d ' ')"
      fi
      PREVIEW="$(head -c 160 "${ARCHIVE_PATH}" 2>/dev/null | tr -dc '[:print:]\n' || true)"
      echo "Warning: Downloaded file from ${url} is not a valid XZ archive (${META}; size=${SIZE_BYTES}B; preview=${PREVIEW})." >&2
      rm -f "${ARCHIVE_PATH}"
      sleep 2
    done
  done

  if [[ "${DOWNLOADED}" -ne 1 ]]; then
    echo "Failed to download a valid FET Linux .tar.xz archive from: ${CANDIDATE_URLS[*]}" >&2
    exit 1
  fi
fi

if command -v xz >/dev/null 2>&1; then
  echo "Extracting archive with tar + xz..."
  tar -xJf "${ARCHIVE_PATH}" --strip-components=1 -C fet-engine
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

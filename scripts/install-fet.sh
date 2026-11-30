#!/usr/bin/env bash
set -euo pipefail

FET_VERSION="${FET_VERSION:-6.28.2}"
FET_INSTALL_DIR="${FET_INSTALL_DIR:-./bin/fet}"
FET_DOWNLOAD_URL="${FET_DOWNLOAD_URL:-https://lalescu.ro/liviu/fet/download/fet-${FET_VERSION}.tar.bz2}"

mkdir -p "${FET_INSTALL_DIR}"

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "${TMP_DIR}"' EXIT

ARCHIVE_PATH="${TMP_DIR}/fet.tar.bz2"

echo "Downloading FET (${FET_VERSION}) from ${FET_DOWNLOAD_URL}..."
if command -v curl >/dev/null 2>&1; then
  curl -fsSL "${FET_DOWNLOAD_URL}" -o "${ARCHIVE_PATH}"
elif command -v wget >/dev/null 2>&1; then
  wget -qO "${ARCHIVE_PATH}" "${FET_DOWNLOAD_URL}"
else
  echo "Error: curl or wget is required to download FET." >&2
  exit 1
fi

echo "Extracting archive into ${FET_INSTALL_DIR}..."
tar -xjf "${ARCHIVE_PATH}" -C "${FET_INSTALL_DIR}" --strip-components=1

FET_CL_BIN="$(find "${FET_INSTALL_DIR}" -maxdepth 3 -type f -name 'fet-cl' -perm -u+x | head -n 1 || true)"
if [[ -z "${FET_CL_BIN}" ]]; then
  echo "Warning: prebuilt fet-cl binary not found in ${FET_INSTALL_DIR}; source archive extracted." >&2
  echo "Build fet-cl or provide a prebuilt archive via FET_DOWNLOAD_URL." >&2
  exit 0
fi

ln -sf "$(cd "$(dirname "${FET_CL_BIN}")" && pwd)/$(basename "${FET_CL_BIN}")" "${FET_INSTALL_DIR}/fet-cl"
echo "fet-cl installed at ${FET_INSTALL_DIR}/fet-cl"

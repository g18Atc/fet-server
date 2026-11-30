#!/usr/bin/env bash
set -euo pipefail

mkdir -p fet-engine
if [ -f "fet-engine/bin/fet-cl" ]; then
  echo "fet-cl already installed."
  exit 0
fi

BASE_URL="https://lalescu.ro/liviu/fet/download/bin/"
ARCHIVE=$(curl -fsSL "$BASE_URL" | grep -oE 'fet-[0-9]+\.[0-9]+\.[0-9]+-bin\.tar\.xz' | head -n 1)

if [ -z "$ARCHIVE" ]; then
  echo "Failed to detect FET Linux binary archive."
  exit 1
fi

echo "Downloading $ARCHIVE..."
curl -fL "${BASE_URL}${ARCHIVE}" -o fet.tar.xz
tar -xJf fet.tar.xz --strip-components=1 -C fet-engine
rm -f fet.tar.xz
chmod +x fet-engine/bin/fet-cl
echo "fet-cl ready at ./fet-engine/bin/fet-cl"

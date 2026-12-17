#!/usr/bin/env bash
set -euo pipefail
[[ $(uname -m) == x86_64 ]] || { echo 'The pinned FET solver bundle requires Linux amd64/x86_64' >&2; exit 1; }
docker info --format 'Docker: {{.ServerVersion}}'
version=$(docker compose version --short | sed 's/^v//')
[[ $(printf '%s\n' 2.24.0 "$version" | sort -V | head -n 1) == 2.24.0 ]] || { echo 'Docker Compose >= 2.24 is required' >&2; exit 1; }
command -v flock > /dev/null
command -v git > /dev/null
echo "Architecture: $(uname -m); available CPUs: $(nproc)"
free -h
df -h /opt
echo 'Existing listeners (ODE owns 80/443; FET uses loopback 3100/3101):'
ss -ltn | awk 'NR == 1 || $4 ~ /:(80|443|3100|3101)$/'

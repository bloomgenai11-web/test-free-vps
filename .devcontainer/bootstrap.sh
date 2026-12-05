#!/usr/bin/env bash
set -euo pipefail
ROOT=""
for d in /workspaces/* "$(pwd)"; do
  if [[ -f "$d/gateway.js" ]]; then ROOT="$d"; break; fi
done
cd "${ROOT:-.}"
bash .devcontainer/setup.sh
bash .devcontainer/start-bot.sh

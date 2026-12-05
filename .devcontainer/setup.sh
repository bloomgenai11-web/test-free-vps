#!/usr/bin/env bash
# Install libraries once, when the Codespace is created.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive

resolve_root() {
  local root=""
  if [[ -n "${containerWorkspaceFolder:-}" && -f "${containerWorkspaceFolder}/gateway.js" ]]; then
    root="${containerWorkspaceFolder}"
  elif [[ -n "${CODESPACE_VSCODE_FOLDER:-}" && -f "${CODESPACE_VSCODE_FOLDER}/gateway.js" ]]; then
    root="${CODESPACE_VSCODE_FOLDER}"
  fi
  if [[ -z "$root" ]]; then
    local here
    here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
    if [[ -f "$here/gateway.js" ]]; then root="$here"; fi
  fi
  if [[ -z "$root" || "$root" == *".codespaces"* ]]; then
    local d found=""
    for d in /workspaces/*; do
      [[ -d "$d" ]] || continue
      case "$d" in */.codespaces) continue ;; esac
      if [[ -f "$d/gateway.js" ]]; then found="$d"; break; fi
    done
    if [[ -n "$found" ]]; then root="$found"; fi
  fi
  if [[ -z "$root" ]]; then root="$(pwd)"; fi
  printf '%s' "$root"
}

ROOT="$(resolve_root)"
cd "$ROOT"
echo "[setup] $ROOT"
git config --global --add safe.directory "*" 2>/dev/null || true

echo "[setup] system libraries"
sudo apt-get update -qq
sudo apt-get install -y --no-install-recommends \
  ca-certificates curl wget xvfb unzip \
  libgtk-3-0 libasound2 libnss3 libnspr4 libgbm1 libdrm2 \
  libx11-xcb1 libxcomposite1 libxdamage1 libxrandr2 libxrender1 \
  libxkbcommon0 libpango-1.0-0 libcairo2 fonts-liberation \
  >/dev/null || true
sudo apt-get clean
sudo rm -rf /var/lib/apt/lists/* 2>/dev/null || true

echo "[setup] npm"
if [[ -f package.json ]]; then
  npm install --no-audit --no-fund
else
  npm install @upstash/redis dotenv express cors
fi

NEED="${NEED_BROWSER:-0}"
if [[ -f .env ]]; then
  line=$(grep -E '^[[:space:]]*NEED_BROWSER=' .env | tail -1 || true)
  if [[ -n "$line" ]]; then NEED="${line#*=}"; NEED="${NEED//\"/}"; NEED="${NEED//\'/}"; fi
fi

if [[ "$NEED" == "1" ]]; then
  echo "[setup] Camoufox"
  npm install camoufox-js --no-audit --no-fund || true
  CAMOUFOX_PIN="${CAMOUFOX_VERSION:-v156.0.1-beta.33}"
  VER_NUM="${CAMOUFOX_PIN#v}"
  DEST="${CAMOUFOX_INSTALL_DIR:-/home/node/.cache/camoufox}"
  ZIP_URL="https://github.com/daijro/camoufox/releases/download/${CAMOUFOX_PIN}/camoufox-${VER_NUM}-lin.x86_64.zip"
  mkdir -p "$DEST"
  if curl -fL --retry 3 -o /tmp/camoufox-pin.zip "$ZIP_URL"; then
    unzip -qo /tmp/camoufox-pin.zip -d "$DEST" || python3 -c "import zipfile; zipfile.ZipFile('/tmp/camoufox-pin.zip').extractall('$DEST')"
    rm -f /tmp/camoufox-pin.zip
    printf '%s\n' "{\"version\":\"${VER_NUM}\",\"release\":\"${CAMOUFOX_PIN}\"}" > "$DEST/version.json"
    chmod +x "$DEST/camoufox-bin" "$DEST/camoufox" 2>/dev/null || true
  else
    npx camoufox-js fetch || true
  fi
else
  echo "[setup] Camoufox skipped (NEED_BROWSER is not 1)"
fi

echo "[setup] done"

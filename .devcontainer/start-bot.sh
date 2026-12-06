#!/usr/bin/env bash
# Each time a Codespace starts: check files, then detach the gateway.
set -euo pipefail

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
echo "[start] $ROOT"
git config --global --add safe.directory "*" 2>/dev/null || true

fail=0
missing=()
ok() { echo "  [OK] $1"; }
bad() { echo "  [FAIL] $1"; fail=1; missing+=("$1"); }

has_key() {
  local k="$1"
  local required="${2:-1}"
  if [[ -n "${!k:-}" ]]; then ok "env:$k"; return 0; fi
  if [[ -f .env ]] && grep -qE "^[[:space:]]*$k=.+" .env; then ok "file:$k"; return 0; fi
  if [[ "$required" == "1" ]]; then bad "$k"; else echo "  [WARN] $k empty"; fi
  return 0
}

[[ -f gateway.js ]] && ok gateway.js || bad "gateway.js"
[[ -f qstash_deadman.js ]] && ok qstash_deadman.js || bad "qstash_deadman.js"
[[ -f plugin_load.js ]] && ok plugin_load.js || bad "plugin_load.js"
command -v node >/dev/null && ok "node $(node -v)" || bad node

SCRIPT_REL="${SCRIPT_PATH:-plugins/active.js}"
if [[ "$SCRIPT_REL" == "plugins/active.js" && -f .env ]]; then
  line=$(grep -E '^[[:space:]]*SCRIPT_PATH=' .env | tail -1 || true)
  if [[ -n "$line" ]]; then
    SCRIPT_REL="${line#*=}"
    SCRIPT_REL="${SCRIPT_REL//\"/}"
    SCRIPT_REL="${SCRIPT_REL//\'/}"
  fi
fi
SCRIPT_REL="${SCRIPT_REL#./}"
[[ -f "$SCRIPT_REL" ]] && ok "plugin:$SCRIPT_REL" || bad "plugin missing: $SCRIPT_REL"

for pkg in @upstash/redis dotenv express cors; do
  if npm list "$pkg" --depth=0 >/dev/null 2>&1; then ok "npm:$pkg"; else bad "npm:$pkg"; fi
done

has_key UPSTASH_REDIS_REST_URL
has_key UPSTASH_REDIS_REST_TOKEN
has_key CODESPACE_TARGET_REPO
has_key QSTASH_TOKEN 0
has_key WATCHDOG_URL 0

if [[ $fail -ne 0 ]]; then
  echo "[start] HELD"
  printf '  - %s\n' "${missing[@]}"
  exit 1
fi

export HEADLESS="${HEADLESS:-true}"
export DISPLAY="${DISPLAY:-:99}"
if ! pgrep -x Xvfb >/dev/null 2>&1 && command -v Xvfb >/dev/null 2>&1; then
  Xvfb :99 -screen 0 1280x800x24 >/dev/null 2>&1 &
  sleep 1
  echo "[start] Xvfb :99"
fi

name=gateway
script=gateway.js
log="$ROOT/gateway.log"
pidfile="$ROOT/gateway.pid"
runner="$ROOT/.devcontainer/run-gateway.sh"

if [[ -f "$pidfile" ]]; then
  oldpid=$(cat "$pidfile" 2>/dev/null || true)
  if [[ -n "$oldpid" ]] && kill -0 "$oldpid" 2>/dev/null; then
    kill "$oldpid" 2>/dev/null || true
    sleep 1
    kill -9 "$oldpid" 2>/dev/null || true
  fi
  rm -f "$pidfile"
fi

cat > "$runner" << EOF
#!/usr/bin/env bash
cd "$ROOT"
export HEADLESS="\${HEADLESS:-true}"
export DISPLAY="\${DISPLAY:-:99}"
export PATH="/usr/local/bin:/usr/bin:\$HOME/.npm-global/bin:\$PATH"
if command -v stdbuf >/dev/null 2>&1; then
  exec stdbuf -oL -eL node $script
else
  exec node $script
fi
EOF
chmod +x "$runner"

if command -v setsid >/dev/null 2>&1; then
  setsid "$runner" >> "$log" 2>&1 < /dev/null &
else
  nohup "$runner" >> "$log" 2>&1 < /dev/null &
fi
echo $! > "$pidfile"
sleep 2
if kill -0 "$(cat "$pidfile")" 2>/dev/null; then
  echo "[start] gateway up pid=$(cat "$pidfile")"
else
  echo "[start] gateway exited. See gateway.log"
  tail -30 "$log" 2>/dev/null || true
fi
echo "[start] tail -f $log"
exit 0

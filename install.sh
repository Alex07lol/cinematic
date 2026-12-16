#!/usr/bin/env bash
set -Eeuo pipefail
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

if [[ -n "${TERMUX_VERSION:-}" || "${PREFIX:-}" == *com.termux* ]]; then
  exec bash "$ROOT/scripts/install-termux.sh" "$@"
fi
case "$(uname -s 2>/dev/null || echo unknown)" in
  Linux) ;;
  *) printf 'This installer currently supports Linux with Docker Compose. Detected: %s\n' "$(uname -s 2>/dev/null || echo unknown)"; exit 2 ;;
esac
confirm_default_yes() {
  local message="$1" answer
  if [[ ! -t 0 ]]; then printf '%s\n' "$message (non-interactive: proceeding)"; return 0; fi
  read -r -p "$message [Y/n] " answer
  [[ -z "$answer" || "$answer" =~ ^[Yy]([Ee][Ss])?$ ]]
}

if ! command -v docker >/dev/null 2>&1 || ! docker compose version >/dev/null 2>&1; then
  if confirm_default_yes 'Docker Engine and Compose v2 are needed. Install using your distribution package manager with elevated privileges?'; then
    bash "$ROOT/scripts/install-docker.sh"
  else echo 'Install Docker Engine and Compose v2 manually, then rerun.' >&2; exit 2; fi
fi

if ! command -v curl >/dev/null 2>&1 || ! command -v python3 >/dev/null 2>&1; then
  if confirm_default_yes 'curl and Python 3 are needed for health checks and first-run setup. Install them with elevated privileges?'; then
    bash "$ROOT/scripts/install-docker.sh" --tools-only
  else echo 'Install curl and Python 3, then rerun.' >&2; exit 2; fi
fi

docker_cmd() {
  if docker info >/dev/null 2>&1; then docker "$@"
  elif command -v sudo >/dev/null 2>&1 && sudo docker info >/dev/null 2>&1; then sudo docker "$@"
  else echo 'Docker daemon is unavailable. Start Docker/Docker Desktop and rerun.' >&2; return 2; fi
}
docker_cmd info >/dev/null

arch="$(uname -m)"; case "$arch" in x86_64|aarch64|arm64) ;; *) echo "Unsupported architecture: $arch (supported: x86_64 and ARM64)." >&2; exit 2;; esac
avail_kb="$(df -Pk "$ROOT" | awk 'NR==2 {print $4}')"
if (( avail_kb < 3145728 )); then echo 'At least 3 GiB free space is recommended for images, metadata, and build layers.' >&2; exit 2; fi
if [[ -r /proc/meminfo ]]; then mem_kb="$(awk '/MemAvailable:/ {print $2}' /proc/meminfo)"; if [[ -n "$mem_kb" ]] && (( mem_kb < 1500000 )); then echo 'Warning: under 1.5 GiB RAM is available. Jellyfin may be slow during its first library scan.'; fi; fi
mkdir -p Media/{Movies,TV\ Shows,Documentaries,Anime,Home\ Videos,Incoming} data/jellyfin/{config,cache} data/cinematic backups
chmod 700 data/cinematic
if [[ ! -f .env ]]; then cp .env.example .env; fi

lan_ip="$(python3 - <<'PY'
import ipaddress, subprocess
try:
    route = subprocess.check_output(['ip', '-4', 'route', 'get', '1.1.1.1'], text=True, stderr=subprocess.DEVNULL).split()
    values = [route[route.index('src') + 1]] if 'src' in route else []
except Exception:
    values = []
try:
    values += subprocess.check_output(['hostname', '-I'], text=True, stderr=subprocess.DEVNULL).split()
except Exception:
    pass
for value in values:
    try:
        address = ipaddress.ip_address(value)
        if address.version == 4 and any(address in ipaddress.ip_network(net) for net in ('10.0.0.0/8','172.16.0.0/12','192.168.0.0/16')):
            print(address); break
    except ValueError:
        pass
PY
)"
python3 - "$ROOT/.env" "${lan_ip:-127.0.0.1}" <<'PY'
from pathlib import Path
import sys
p=Path(sys.argv[1]); discovered=sys.argv[2]
lines=p.read_text().splitlines() if p.exists() else []
found=False; out=[]
for line in lines:
    if line.startswith('CINEMATIC_BIND='):
        found=True
        if line.partition('=')[2].strip() in ('', '0.0.0.0'):
            line='CINEMATIC_BIND='+discovered
    out.append(line)
if not found: out.append('CINEMATIC_BIND='+discovered)
p.write_text('\n'.join(out)+'\n')
PY
python3 - "$ROOT/.env" "$(id -u)" "$(id -g)" <<'PY'
from pathlib import Path
import sys
p=Path(sys.argv[1]); lines=p.read_text().splitlines() if p.exists() else []
values={'CINEMATIC_UID':sys.argv[2],'CINEMATIC_GID':sys.argv[3]}
for key,value in values.items():
    for i,line in enumerate(lines):
        if line.startswith(key+'='):
            lines[i]=key+'='+value
            break
    else: lines.append(key+'='+value)
p.write_text('\n'.join(lines)+'\n')
PY
bind="$(awk -F= '/^CINEMATIC_BIND=/{print $2}' .env)"; bind="${bind:-127.0.0.1}"
if docker_cmd container inspect cinematic-jellyfin >/dev/null 2>&1; then
  existing_dir="$(docker_cmd inspect -f '{{ index .Config.Labels "com.docker.compose.project.working_dir" }}' cinematic-jellyfin 2>/dev/null || true)"
  if [[ "$existing_dir" != "$ROOT" ]]; then
    echo 'A container named cinematic-jellyfin belongs to another installation. Stopping to protect it.' >&2
    echo 'Connect Cinematic to that existing Jellyfin server or resolve the name collision first.' >&2
    exit 3
  fi
  echo 'Existing Cinematic installation detected; preserving its data and applying the current Compose configuration.'
fi
printf 'Building Cinematic for Linux/%s...\n' "$arch"
docker_cmd compose up -d --build
port="$(awk -F= '/^CINEMATIC_PORT=/{print $2}' .env)"; port="${port:-8080}"
healthy=0
for attempt in {1..30}; do
  if curl -fsS "http://${bind}:${port}/healthz" >/dev/null 2>&1; then healthy=1; break; fi
  sleep 2
done
if (( ! healthy )); then
  echo 'Gateway/Jellyfin did not become healthy. Check ./cinematic logs gateway and ./cinematic logs jellyfin.' >&2
  docker_cmd compose ps
  exit 1
fi
printf '\nCinematic is running at http://%s:%s\n' "$bind" "$port"
printf 'Add media under: %s/Media/\n' "$ROOT"
if command -v hostname >/dev/null 2>&1; then
  printf 'Local network URL: http://%s:%s\n' "$bind" "$port"
fi

if [[ -f "$ROOT/scripts/setup-jellyfin.py" ]]; then
  python3 "$ROOT/scripts/setup-jellyfin.py" "http://${bind}:${port}/jellyfin" || echo "Finish Jellyfin setup at http://${bind}:${port}/admin"
fi

if command -v tailscale >/dev/null 2>&1; then
  if tailscale status >/dev/null 2>&1; then
    printf 'Tailscale: connected; address: %s\n' "$(tailscale ip -4 2>/dev/null | head -n 1)"
    bash "$ROOT/scripts/install-tailscale.sh" "http://${bind}:${port}" || echo 'Tailscale Serve was not configured; review its status before remote access.'
  elif confirm_default_yes 'Tailscale is installed but not connected. Authenticate this server now?'; then
    bash "$ROOT/scripts/install-tailscale.sh" "http://${bind}:${port}" || echo 'Tailscale needs attention; local playback remains available.'
  fi
elif confirm_default_yes 'Install Tailscale now for private remote access?'; then
  bash "$ROOT/scripts/install-tailscale.sh" "http://${bind}:${port}" || echo 'Tailscale setup did not complete; local playback remains available.'
else
  echo 'Tailscale skipped. Remote access will not be configured.'
fi

if command -v tailscale >/dev/null 2>&1 && tailscale status >/dev/null 2>&1; then
  tail_dns="$(tailscale status --json 2>/dev/null | python3 -c 'import json,sys; print(json.load(sys.stdin).get("Self",{}).get("DNSName","").rstrip("."))' 2>/dev/null || true)"
  if [[ -n "$tail_dns" ]] && tailscale serve status 2>/dev/null | grep -Fq "http://${bind}:${port}"; then
    printf 'Private Tailscale URL: https://%s/\n' "$tail_dns"
  else echo 'Tailscale is connected, but no Cinematic Serve URL was verified.'; fi
else
  echo 'Tailscale: disconnected; no remote address configured.'
fi
printf '\nManagement: ./cinematic status | logs | doctor | backup | update\n'

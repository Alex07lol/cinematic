#!/data/data/com.termux/files/usr/bin/bash
set -Eeuo pipefail
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
ALIAS=cinematic
PRIVATE="$HOME/.local/share/cinematic"
CONFIG="$HOME/.config/cinematic"
MEDIA="$HOME/storage/shared/Cinematic"
prior_mode=''
mkdir -p "$PRIVATE" "$CONFIG"

if [[ -r "$CONFIG/server.env" ]]; then
  # Stop only the supervisor recorded by this Cinematic install before replacing
  # its binaries or re-detecting Jellyfin. A standalone Jellyfin is left alone.
  source "$CONFIG/server.env"
  prior_mode="${CINEMATIC_MODE:-}"
  old_private="${CINEMATIC_PRIVATE:-$PRIVATE}"
  if [[ -f "$old_private/run/supervisor.pid" ]] && kill -0 "$(cat "$old_private/run/supervisor.pid")" 2>/dev/null; then
    bash "$ROOT/scripts/termux-manager.sh" stop
  fi
fi

if [[ -z "${TERMUX_VERSION:-}" && "${PREFIX:-}" != *com.termux* ]]; then
  echo 'This installer entry point is for Termux on Android.' >&2; exit 2
fi
case "$(uname -m)" in aarch64|arm64|x86_64) ;; *) echo "Unsupported Termux architecture: $(uname -m). Use ARM64 or x86_64." >&2; exit 2 ;; esac

free_kb="$(df -Pk "$HOME" | awk 'NR==2 {print $4}')"
if [[ -n "$free_kb" ]] && (( free_kb < 4194304 )); then
  echo 'Warning: less than 4 GiB is free in Termux private storage. Jellyfin, packages, and metadata may need more room.'
fi

if [[ -r /proc/meminfo ]]; then
  mem_kb="$(awk '/MemAvailable:/ {print $2}' /proc/meminfo)"
  if [[ -n "$mem_kb" ]] && (( mem_kb < 1500000 )); then
    echo 'Warning: available RAM is below 1.5 GiB. Use Direct Play; this phone may not be able to transcode video.'
  fi
fi

echo 'Installing Termux build and supervision packages...'
pkg update -y
pkg install -y bash coreutils curl ffmpeg git golang iproute2 nodejs-lts proot-distro python termux-tools

node_version="$(node -p 'process.versions.node' 2>/dev/null || echo 0.0.0)"
node_major="${node_version%%.*}"
node_tail="${node_version#*.}"
node_minor="${node_tail%%.*}"
if (( node_major < 20 || (node_major == 20 && node_minor < 19) || node_major == 21 || (node_major == 22 && node_minor < 12) )); then
  echo "Node.js 20.19+ or 22.12+ is required (found $node_version)." >&2; exit 2
fi
go_version="$(go env GOVERSION | sed 's/^go//')"
if ! printf '%s\n%s\n' 1.24.0 "$go_version" | sort -V -C; then
  echo "Go 1.24 or newer is required (found $go_version)." >&2; exit 2
fi

if ! command -v termux-setup-storage >/dev/null 2>&1; then
  echo 'This Termux installation is missing termux-setup-storage. Check its app source and install termux-tools, then rerun.' >&2
  exit 2
fi
echo 'Android will ask Termux for shared-storage access. Approve it so media folders can be created.'
termux-setup-storage || true
for _ in {1..30}; do [[ -d "$HOME/storage/shared" ]] && break; sleep 1; done
if [[ ! -d "$HOME/storage/shared" ]]; then echo 'Shared storage is unavailable. Grant Termux file access in Android settings, then rerun.' >&2; exit 2; fi
for folder in 'Movies' 'TV Shows' 'Documentaries' 'Anime' 'Home Videos' 'Incoming'; do mkdir -p "$MEDIA/$folder"; done
storage_probe="$MEDIA/.cinematic-write-test-$$"
if ! (umask 077; : > "$storage_probe") 2>/dev/null; then
  echo "Termux cannot write to $MEDIA. Revoke and regrant Android shared-storage permission, then rerun." >&2
  exit 2
fi
rm -f "$storage_probe"
media_free_kb="$(df -Pk "$MEDIA" 2>/dev/null | awk 'NR==2 {print $4}')"
if [[ -n "$media_free_kb" ]]; then
  echo "Shared media storage available: $((media_free_kb / 1024 / 1024)) GiB"
fi

echo 'Building the production frontend and lightweight Go gateway...'
cd "$ROOT"
npm ci --no-audit --no-fund
npm run build
mkdir -p "$PRIVATE/bin" "$PRIVATE/logs" "$PRIVATE/run" "$ROOT/dist"
case "$(uname -m)" in x86_64) go_arch=amd64 ;; aarch64|arm64) go_arch=arm64 ;; esac
go_os=android
GOOS="$go_os" GOARCH="$go_arch" CGO_ENABLED=0 go build -trimpath -ldflags='-s -w' -o "$PRIVATE/bin/cinematic-gateway" ./apps/gateway
chmod 700 "$PRIVATE/bin/cinematic-gateway"

cat > "$PRIVATE/bin/loopback-jellyfin.py" <<'PY'
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

path = Path(sys.argv[1])
if path.exists():
    root = ET.parse(path).getroot()
else:
    root = ET.Element("NetworkConfiguration")
for name, values in (("LocalNetworkAddresses", ["127.0.0.1"]), ("AutoDiscovery", ["false"]), ("EnableUPnP", ["false"])):
    node = root.find(name)
    if node is None:
        node = ET.SubElement(root, name)
    node.clear()
    if name == "LocalNetworkAddresses":
        for value in values:
            ET.SubElement(node, "string").text = value
    else:
        node.text = values[0]
path.parent.mkdir(parents=True, exist_ok=True)
ET.ElementTree(root).write(path, encoding="utf-8", xml_declaration=True)
path.chmod(0o600)
PY
chmod 700 "$PRIVATE/bin/loopback-jellyfin.py"

mode=''
if curl -fsS --max-time 2 http://127.0.0.1:8096/health >/dev/null 2>&1; then
  mode=external
  echo 'Found an existing Jellyfin server on 127.0.0.1:8096; leaving its configuration and data alone.'
else
  if apt-cache show jellyfin-server 2>/dev/null | grep -q '^Package: jellyfin-server$'; then
    echo 'Native Termux Jellyfin is available; checking package installation and real startup health...'
    if pkg install -y jellyfin-server jellyfin-ffmpeg; then
      python "$PRIVATE/bin/loopback-jellyfin.py" "$PRIVATE/jellyfin/config/network.xml"
      if bash "$ROOT/scripts/termux-manager.sh" _probe-native; then mode=native; fi
    fi
  else
    echo 'No native Jellyfin package is available from the configured Termux repositories.'
  fi
fi

if [[ -z "$mode" ]]; then
  echo 'Native Jellyfin is unavailable or did not pass its startup check. Installing the Debian PRoot fallback.'
  if ! command -v proot-distro >/dev/null 2>&1; then pkg install -y proot-distro proot; fi
  if proot-distro list -q 2>/dev/null | grep -Fxq "$ALIAS"; then
    if [[ "$prior_mode" != proot ]]; then
      echo "A PRoot distro named '$ALIAS' already exists and is not registered as Cinematic. Rename/remove that distro yourself or change ALIAS in the installer; no existing container was modified." >&2
      exit 2
    fi
  else
    proot-distro install --name "$ALIAS" debian
  fi
  proot-distro login --bind "$MEDIA:/media" "$ALIAS" -- /bin/bash -lc '
    set -e
    export DEBIAN_FRONTEND=noninteractive
    apt-get update
    apt-get install -y ca-certificates curl gnupg
    cd /tmp
    curl -fsSLO https://repo.jellyfin.org/install-debuntu.sh
    curl -fsSLO https://repo.jellyfin.org/install-debuntu.sh.sha256sum
    sha256sum -c install-debuntu.sh.sha256sum
    bash ./install-debuntu.sh
    apt-get update
    old_policy=""
    if [ -e /usr/sbin/policy-rc.d ]; then cp -a /usr/sbin/policy-rc.d /tmp/cinematic-policy-rc.d; old_policy=1; fi
    printf "#!/bin/sh\\nexit 101\\n" > /usr/sbin/policy-rc.d
    chmod 755 /usr/sbin/policy-rc.d
    restore_policy() { if [ -n "$old_policy" ]; then cp -a /tmp/cinematic-policy-rc.d /usr/sbin/policy-rc.d; else rm -f /usr/sbin/policy-rc.d; fi; }
    trap restore_policy EXIT
    apt-get install -y jellyfin
    restore_policy
    trap - EXIT
    python3 - /etc/jellyfin/network.xml
    command -v jellyfin
  ' < "$PRIVATE/bin/loopback-jellyfin.py"
  mode=proot
fi

bind_addr=127.0.0.1
[[ "$mode" == external ]] && bind_addr=0.0.0.0

cat > "$CONFIG/server.env" <<EOF
CINEMATIC_ROOT=$(printf '%q' "$ROOT")
CINEMATIC_PRIVATE=$(printf '%q' "$PRIVATE")
CINEMATIC_MEDIA=$(printf '%q' "$MEDIA")
CINEMATIC_MODE=$(printf '%q' "$mode")
CINEMATIC_PORT=8080
CINEMATIC_BIND=$bind_addr
CINEMATIC_JELLYFIN_URL=http://127.0.0.1:8096
CINEMATIC_TAILSCALE_IP=''
EOF
chmod 600 "$CONFIG/server.env"

cat > "$PREFIX/bin/cinematic" <<EOF
#!/data/data/com.termux/files/usr/bin/bash
source '$CONFIG/server.env'
exec bash "\$CINEMATIC_ROOT/scripts/termux-manager.sh" "\$@"
EOF
chmod 700 "$PREFIX/bin/cinematic"

echo "Starting Cinematic in $mode mode..."
bash "$ROOT/scripts/termux-manager.sh" start
healthy=0
for _ in {1..45}; do
  if curl -fsS --max-time 2 "http://127.0.0.1:${CINEMATIC_PORT:-8080}/healthz" >/dev/null 2>&1; then healthy=1; break; fi
  sleep 2
done
if (( ! healthy )); then
  echo 'Cinematic did not become healthy. Run cinematic doctor and cinematic logs to inspect the reason.' >&2
  exit 1
fi

if [[ "$mode" != external ]]; then cinematic setup; fi
source "$CONFIG/server.env"

local_ip="$(ip -4 -o addr show scope global 2>/dev/null | awk '$4 !~ /^127\\./ {sub(/\/.*/,"",$4); print $4; exit}')"
tail_ip="$(ip -4 -o addr show scope global 2>/dev/null | awk '$4 ~ /^100\\./ {sub(/\/.*/,"",$4); print $4; exit}')"
if [[ -z "$tail_ip" && -t 0 ]]; then
  read -r -p 'Tailscale Android app IP (press Enter to skip): ' manual_tail_ip
  if [[ -n "$manual_tail_ip" ]] && python - "$manual_tail_ip" <<'PY'
import ipaddress, sys
try:
    address = ipaddress.ip_address(sys.argv[1])
    raise SystemExit(0 if address.version == 4 and address in ipaddress.ip_network("100.64.0.0/10") else 1)
except ValueError:
    raise SystemExit(1)
PY
  then
    tail_ip="$manual_tail_ip"
    python - "$CONFIG/server.env" "$tail_ip" <<'PY'
from pathlib import Path
import sys
path = Path(sys.argv[1]); lines = path.read_text().splitlines()
lines = ["CINEMATIC_TAILSCALE_IP='" + sys.argv[2] + "'" if line.startswith("CINEMATIC_TAILSCALE_IP=") else line for line in lines]
path.write_text("\n".join(lines) + "\n")
PY
  fi
fi
echo
echo 'Cinematic is running. Keep Termux from being battery-optimized for background playback.'
echo "Local device URL : http://127.0.0.1:${CINEMATIC_PORT:-8080}"
if [[ "${CINEMATIC_BIND:-127.0.0.1}" == 0.0.0.0 ]]; then [[ -n "$local_ip" ]] && echo "Wi-Fi URL        : http://${local_ip}:${CINEMATIC_PORT:-8080}"; fi
if [[ -n "$tail_ip" && "${CINEMATIC_BIND:-127.0.0.1}" == 0.0.0.0 ]]; then
  echo "Tailscale URL    : http://${tail_ip}:${CINEMATIC_PORT:-8080}"
else
  echo 'Tailscale        : install the official Android app, sign in, approve its VPN prompt, then check cinematic network.'
  echo '                  https://tailscale.com/download/android'
fi
echo "TV mode          : http://127.0.0.1:${CINEMATIC_PORT:-8080}/tv"
echo "Media folders    : $MEDIA"
echo "Admin            : http://127.0.0.1:${CINEMATIC_PORT:-8080}/admin"
echo 'Commands         : cinematic status | logs | doctor | scan | stop | start'
if command -v termux-wake-lock >/dev/null 2>&1; then echo 'Wake lock is enabled while the service supervisor runs.'; fi
echo 'Android can still stop background apps under memory or battery pressure; keep Termux battery optimization disabled.'

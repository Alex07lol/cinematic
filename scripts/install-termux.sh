#!/data/data/com.termux/files/usr/bin/bash
set -Eeuo pipefail
ORIGINAL_ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
ALIAS="${CINEMATIC_PROOT_ALIAS:-cinematic}"
PRIVATE="$HOME/.local/share/cinematic"
CONFIG="$HOME/.config/cinematic"
MEDIA="$HOME/storage/shared/Cinematic"
STATE="$PRIVATE/state/stages"
LOG="$PRIVATE/logs/install.log"
ROOT="$ORIGINAL_ROOT"
CURRENT_STAGE='initialization'
CURRENT_COMMAND=''
VERBOSE=0
FORCE_FRONTEND=0
FORCE_GATEWAY=0
REPAIR=0
DOCTOR=0

usage() { cat <<'HELP'
Usage: bash install.sh [OPTIONS]
  --resume             Continue safely; completed, current stages are skipped
  --repair             Revalidate installation and rebuild missing artifacts
  --rebuild-frontend   Force npm ci and production frontend build
  --rebuild-gateway    Force gateway rebuild
  --doctor             Print compatibility information without installing
  --verbose            Show full command output
  --help               Show this help
HELP
}
while (($#)); do
  case "$1" in
    --resume) ;;
    --repair) REPAIR=1 ;;
    --rebuild-frontend) FORCE_FRONTEND=1 ;;
    --rebuild-gateway) FORCE_GATEWAY=1 ;;
    --doctor) DOCTOR=1 ;;
    --verbose) VERBOSE=1 ;;
    --help|-h) usage; exit 0 ;;
    *) echo "Unknown installer option: $1" >&2; usage >&2; exit 2 ;;
  esac
  shift
done
mkdir -p "$PRIVATE" "$CONFIG" "$PRIVATE/logs" "$PRIVATE/run" "$STATE"
chmod 700 "$PRIVATE" "$CONFIG" "$PRIVATE/logs" "$PRIVATE/run"
if [[ -f "$LOG" ]] && (( $(wc -c < "$LOG") > 5242880 )); then
  [[ ! -f "$LOG.1" ]] || mv -f "$LOG.1" "$LOG.2"
  mv -f "$LOG" "$LOG.1"
fi
exec > >(tee -a "$LOG") 2>&1
if ((VERBOSE)); then set -x; fi
log() { printf '[%s] %s\n' "$(date -u +%FT%TZ)" "$*"; }
run() {
  CURRENT_COMMAND="$*"
  log "+ $*"
  "$@"
  CURRENT_COMMAND=''
}
fail_report() {
  local rc=$? failed_command="${CURRENT_COMMAND:-${BASH_COMMAND:-unknown}}"
  [[ $rc -eq 0 ]] && return
  printf '\n[FAILED] Stage: %s\nPlatform: android-%s\nNode.js: %s\nnpm: %s\nGo: %s\nCommand: %s\nExit status: %s\nLog: %s\n\nInstallation data and media have been preserved. Resume with: bash install.sh --resume\n' \
    "$CURRENT_STAGE" "$(cinematic_arch "$(uname -m)" 2>/dev/null || uname -m)" \
    "$(node --version 2>/dev/null || echo missing)" "$(npm --version 2>/dev/null || echo missing)" \
    "$(go version 2>/dev/null | awk '{print $3}' || echo missing)" "$failed_command" "$rc" "$LOG" >&2
  exit "$rc"
}
trap fail_report ERR
source "$ORIGINAL_ROOT/scripts/termux-lib.sh"

stage_key() { printf '%s' "$*" | sha256sum | awk '{print $1}'; }
file_key() {
  local f
  for f in "$@"; do [[ -f "$f" ]] && sha256sum "$f" || printf 'missing:%s\n' "$f"; done | sha256sum | awk '{print $1}'
}
stage() {
  local id="$1" label="$2" key="$3" valid="$4"; shift 4
  local stamp="$STATE/$id"
  CURRENT_STAGE="$label"
  printf '\n[%s] %s\n' "$id" "$label"
  if (( ! REPAIR )); then
    if cinematic_stage_is_current "$stamp" "$key" && eval "$valid"; then
      echo "  Complete and unchanged; skipping."
      return 0
    fi
  fi
  rm -f "$stamp"
  log "[stage $id] begin: $label"
  "$@"
  eval "$valid"
  cinematic_stage_mark_complete "$stamp" "$key"
  log "[stage $id] complete: $label"
}
file_key_tree() {
  local dir="$1"
  find "$dir" -type f -print0 | sort -z | xargs -0 -r sha256sum | sha256sum | awk '{print $1}'
}

platform_report() {
  local arch nodever npmver gover mem='unknown' disk='unknown' android='unknown'
  arch="$(cinematic_arch "$(uname -m)")" || { echo "Unsupported Termux architecture: $(uname -m). Supported: ARM64 and x86_64." >&2; return 2; }
  nodever="$(node -p 'process.versions.node' 2>/dev/null || echo missing)"
  npmver="$(npm --version 2>/dev/null || echo missing)"
  gover="$(go version 2>/dev/null | awk '{print $3}' || echo missing)"
  [[ -r /proc/meminfo ]] && mem="$(awk '/MemAvailable:/ {printf "%.0f MiB", $2/1024}' /proc/meminfo)"
  [[ -d "$HOME" ]] && disk="$(df -h "$HOME" | awk 'NR==2 {print $4 " free of " $2}')"
  [[ -r /system/build.prop ]] && android="$(grep -m1 '^ro.build.version.release=' /system/build.prop | cut -d= -f2-)"
  printf 'Platform: Android %s / %s\nNode.js: %s\nnpm: %s\nGo: %s\nAvailable RAM: %s\nTermux storage: %s\n' "$android" "$arch" "$nodever" "$npmver" "$gover" "$mem" "$disk"
  if [[ "${mem%% *}" =~ ^[0-9]+$ ]] && (( ${mem%% *} < 1500 )); then echo 'Warning: less than 1.5 GiB RAM is available; transcoding may overwhelm this phone.'; fi
}
if [[ -z "${TERMUX_VERSION:-}" && "${PREFIX:-}" != *com.termux* ]]; then
  echo 'This installer entry point is for Termux on Android.' >&2; exit 2
fi
if ((DOCTOR)); then platform_report; exit 0; fi

# Android shared storage is exposed through several aliases. Detect common paths
# plus EXTERNAL_STORAGE before npm/Go can write node_modules or binaries there.
shared_roots=("$HOME/storage/shared" "${EXTERNAL_STORAGE:-}" /storage/emulated/0 /storage/self/primary /sdcard /mnt/runtime/default/emulated/0)
on_shared_storage=0
for shared_root in "${shared_roots[@]}"; do
  if cinematic_path_is_within "$ORIGINAL_ROOT" "$shared_root"; then on_shared_storage=1; break; fi
done
if ((on_shared_storage)); then
  PRIVATE_ROOT="$PRIVATE/source"
  mkdir -p "$PRIVATE_ROOT"
  tar -C "$ORIGINAL_ROOT" --exclude='./.git' --exclude='./node_modules' --exclude='./dist' \
    --exclude='./Media' --exclude='./data' --exclude='./backups' -cf - . | tar -C "$PRIVATE_ROOT" -xf -
  ROOT="$PRIVATE_ROOT"
fi
source "$ROOT/scripts/termux-lib.sh"
ARCH="$(cinematic_arch "$(uname -m)")" || { echo "Unsupported Termux architecture: $(uname -m)." >&2; exit 2; }
platform_report

install_packages() {
  command -v pkg >/dev/null || { echo 'Termux pkg is missing. Install the official Termux app from F-Droid or GitHub Releases, then retry.' >&2; return 2; }
  # Termux repositories move; recover stale package indexes before reporting failure.
  if ! pkg update -y; then
    echo 'Termux package index update failed. In Termux run: termux-change-repo, select a current mirror, then retry.' >&2
    return 2
  fi
  pkg install -y bash coreutils curl ffmpeg git golang iproute2 nodejs-lts proot-distro python termux-tools
  command -v node >/dev/null && command -v npm >/dev/null && command -v go >/dev/null && command -v ffmpeg >/dev/null || {
    echo 'One or more required Termux packages did not install: nodejs-lts, golang, ffmpeg, coreutils.' >&2; return 2; }
}
check_runtimes() {
  local node_version go_version
  node_version="$(node -p 'process.versions.node')"
  cinematic_version_at_least "$node_version" 20.19.0 || { echo "Node.js >=20.19 required; found $node_version." >&2; return 2; }
  # Node 21 was never an LTS runtime and is not a supported build target.
  if [[ "$node_version" == 21.* || "$node_version" == 23.* ]]; then echo "Unsupported Node.js line $node_version; use Termux nodejs-lts (24.x)." >&2; return 2; fi
  go_version="$(go env GOVERSION | sed 's/^go//')"
  cinematic_version_at_least "$go_version" 1.24.0 || { echo "Go >=1.24 required; found $go_version." >&2; return 2; }
  node -e 'if (process.platform !== "android") { console.error(`Expected native Termux Android Node, got ${process.platform}`); process.exit(2) }'
}
request_storage() {
  command -v termux-setup-storage >/dev/null || { echo 'termux-setup-storage is missing; install/update termux-tools from an official Termux source.' >&2; return 2; }
  echo 'Android will ask Termux for shared file access. Approve the permission prompt.'
  termux-setup-storage || true
  for _ in {1..30}; do [[ -d "$HOME/storage/shared" ]] && break; sleep 1; done
  [[ -d "$HOME/storage/shared" ]] || { echo 'Android shared storage is unavailable. Grant Termux file access in Android settings and rerun.' >&2; return 2; }
  mkdir -p "$MEDIA"
  local probe="$MEDIA/.cinematic-permission-check-$$"
  (umask 077; printf 'cinematic' > "$probe") && [[ "$(cat "$probe")" == cinematic ]] || {
    echo "Termux cannot read/write $MEDIA. Enable Files and media access for Termux, then rerun." >&2; return 2; }
  rm -f "$probe"
  for folder in 'Movies' 'TV Shows' 'Documentaries' 'Anime' 'Home Videos' 'Incoming'; do mkdir -p "$MEDIA/$folder"; done
  df -h "$MEDIA" | awk 'NR==2 {print "Shared storage: " $4 " free of " $2}'
  local free_kb
  free_kb="$(df -Pk "$HOME" | awk 'NR==2 {print $4}')"
  if [[ "$free_kb" =~ ^[0-9]+$ ]] && (( free_kb < 4194304 )); then
    echo 'Warning: under 4 GiB remains in Termux private storage; the Debian PRoot fallback may need more space.'
  fi
}
storage_valid() {
  [[ -d "$MEDIA/Movies" ]] || return 1
  local probe="$MEDIA/.cinematic-stage-check-$$"
  (umask 077; printf x > "$probe") 2>/dev/null || return 1
  if [[ "$(cat "$probe" 2>/dev/null)" == x ]]; then rm -f "$probe"; return 0; fi
  rm -f "$probe"
  return 1
}

rolldown_import_check() {
  node --input-type=module <<'NODE'
import process from 'node:process';
const mod = await import('rolldown');
if (typeof mod.rolldown !== 'function') throw new Error('rolldown export unavailable');
console.log(`Rolldown loaded on ${process.platform}/${process.arch}`);
NODE
}
npm_dependencies_valid() {
  cd "$ROOT" || return 1
  [[ -x "$ROOT/node_modules/.bin/vite" ]] || return 1
  [[ "$(node -p 'require("./node_modules/typescript/package.json").version' 2>/dev/null)" == 6.0.3 ]] || return 1
  if [[ -f "$PRIVATE/state/rolldown-wasi" ]]; then
    NAPI_RS_FORCE_WASI=error node --input-type=module -e 'const r=await import("rolldown"); if(typeof r.rolldown!=="function") process.exit(1)' >/dev/null 2>&1
  else
    rolldown_import_check >/dev/null 2>&1
  fi
}
ensure_rolldown_fallback() {
  if rolldown_import_check; then
    rm -f "$PRIVATE/state/rolldown-wasi"
  else
    local rolldown_version
    rolldown_version="$(node -p 'require("./node_modules/rolldown/package.json").version')"
    echo "Rolldown native binding is unavailable or crashed. Installing the matching WASI fallback ($rolldown_version)."
    local expected_integrity actual_integrity
    expected_integrity="$(node -e 'const l=require("./package-lock.json"); process.stdout.write(l.packages["node_modules/@rolldown/binding-wasm32-wasi"]?.integrity ?? "")')"
    actual_integrity="$(npm view "@rolldown/binding-wasm32-wasi@$rolldown_version" dist.integrity)"
    [[ -n "$expected_integrity" && "$actual_integrity" == "$expected_integrity" ]] || {
      echo 'Rolldown WASI fallback integrity does not match package-lock.json; refusing to install it.' >&2; return 2; }
    npm install --no-save --package-lock=false --force "@rolldown/binding-wasm32-wasi@$rolldown_version"
    NAPI_RS_FORCE_WASI=error node --input-type=module -e 'const r=await import("rolldown"); if(typeof r.rolldown!=="function") process.exit(1)'
    printf '%s\n' "$rolldown_version" > "$PRIVATE/state/rolldown-wasi"
    chmod 600 "$PRIVATE/state/rolldown-wasi"
  fi
  # Lightning CSS is optional in this app: Vite uses its default PostCSS path.
  # Probe it separately so a SIGILL cannot take down the installer process.
  if ! node --input-type=module -e 'const x=await import("lightningcss"); if(typeof x.transform!=="function") process.exit(1)' >/dev/null 2>&1; then
    echo 'Lightning CSS native binding is not loadable on this Android runtime; Vite is configured to use PostCSS, so it is not required for this build.'
  fi
}
install_frontend() {
  cd "$ROOT"
  npm ci --include=optional --no-audit --no-fund
  # Probe in child Node processes: SIGILL from a native addon must not terminate
  # the installer. Rolldown WASI is the supported automatic Android fallback.
  ensure_rolldown_fallback
  local ts_version
  ts_version="$(node -p 'require("./node_modules/typescript/package.json").version')"
  [[ "$ts_version" == 6.0.3 ]] || { echo "Expected pinned TypeScript 6.0.3, found $ts_version." >&2; return 2; }
  node_modules/.bin/tsc --version
}
build_frontend() {
  if [[ -f "$PRIVATE/state/rolldown-wasi" ]]; then
    (cd "$ROOT" && NAPI_RS_FORCE_WASI=error npm run build)
  else
    (cd "$ROOT" && npm run build)
  fi
}
build_gateway() {
  local target_arch="$ARCH" target_os=android
  # Go's Android/amd64 target requires a C toolchain. Run a pure Go Linux/amd64
  # gateway inside the managed Debian PRoot on x86_64 Android instead.
  if [[ "$ARCH" == amd64 ]]; then target_os=linux; fi
  (cd "$ROOT/apps/gateway" && GOOS="$target_os" GOARCH="$target_arch" CGO_ENABLED=0 go build -trimpath -ldflags='-s -w' -o "$PRIVATE/bin/cinematic-gateway.tmp" .)
  [[ -s "$PRIVATE/bin/cinematic-gateway.tmp" ]] || { echo 'Go produced no gateway executable.' >&2; return 1; }
  chmod 700 "$PRIVATE/bin/cinematic-gateway.tmp"
  mv -f "$PRIVATE/bin/cinematic-gateway.tmp" "$PRIVATE/bin/cinematic-gateway"
}

stage 01 'Platform and architecture detection' "$(stage_key "android:$ARCH:$(uname -m)")" '[[ "$ARCH" == arm64 || "$ARCH" == amd64 ]]' true
stage 02 'Termux system dependencies' "$(stage_key packages-v3)" 'command -v node && command -v go && command -v ffmpeg && command -v proot-distro' install_packages
stage 03 'Storage permission and capacity' "$(stage_key "$MEDIA")" storage_valid request_storage
stage 04 'Node.js and Go compatibility' "$(stage_key "$(node -p 'process.versions.node' 2>/dev/null || echo missing):$(go version 2>/dev/null || echo missing)")" 'node -e '\''process.exit(process.platform === "android" ? 0 : 1)'\''' check_runtimes

pkg_key="$(file_key "$ROOT/package.json" "$ROOT/package-lock.json")"
if ((FORCE_FRONTEND)); then rm -f "$STATE/05" "$STATE/06"; fi
stage 05 'npm dependency installation' "$pkg_key" npm_dependencies_valid install_frontend
front_key="$(stage_key "$(file_key "$ROOT/package.json" "$ROOT/package-lock.json" "$ROOT/tsconfig.app.json" "$ROOT/tsconfig.json" "$ROOT/vite.config.ts")$(file_key_tree "$ROOT/apps/web/src")")"
stage 06 'Strict TypeScript check and production frontend build' "$front_key" '[[ -s "$ROOT/dist/index.html" ]]' build_frontend
gateway_key="$(stage_key "$(file_key "$ROOT/apps/gateway/go.mod" "$ROOT/apps/gateway/go.sum")$(file_key_tree "$ROOT/apps/gateway")")"
if ((FORCE_GATEWAY)); then rm -f "$STATE/07"; fi
stage 07 'Android Go gateway compilation' "$gateway_key:$(go version):android-$ARCH" '[[ -x "$PRIVATE/bin/cinematic-gateway" ]]' build_gateway

# Create private Jellyfin paths before selecting native or PRoot. Never delete these.
mkdir -p "$PRIVATE/jellyfin"/{data,config,cache} "$PRIVATE/config" "$PRIVATE/bin"
chmod 700 "$PRIVATE/jellyfin" "$PRIVATE/jellyfin"/{data,config,cache}
cat > "$PRIVATE/bin/loopback-jellyfin.py" <<'PY'
import sys
import xml.etree.ElementTree as ET
from pathlib import Path
p=Path(sys.argv[1]); root=ET.parse(p).getroot() if p.exists() else ET.Element('NetworkConfiguration')
for name, value in [('LocalNetworkAddresses','127.0.0.1'),('AutoDiscovery','false'),('EnableUPnP','false')]:
    node=root.find(name)
    if node is None: node=ET.SubElement(root,name)
    node.clear()
    if name=='LocalNetworkAddresses': ET.SubElement(node,'string').text=value
    else: node.text=value
p.parent.mkdir(parents=True,exist_ok=True); ET.ElementTree(root).write(p,encoding='utf-8',xml_declaration=True); p.chmod(0o600)
PY
chmod 700 "$PRIVATE/bin/loopback-jellyfin.py"

proot_marker="$PRIVATE/state/proot-owner"
proot_install_named() {
  local help
  help="$(proot-distro install --help 2>&1 || true)"
  if grep -q -- '--name' <<<"$help"; then
    proot-distro install --name "$ALIAS" debian
  elif grep -q -- '--override-alias' <<<"$help"; then
    proot-distro install --override-alias "$ALIAS" debian
  else
    echo "Installed proot-distro $(proot-distro --version 2>&1 | head -n 1) lacks supported named-install options; update Termux proot-distro and retry." >&2
    return 2
  fi
}
ensure_proot_container() {
  command -v proot-distro >/dev/null || pkg install -y proot-distro proot
  if proot-distro list -q 2>/dev/null | grep -Fxq "$ALIAS"; then
    cinematic_proot_owned "$proot_marker" "$ALIAS" "$PRIVATE" || {
      echo "PRoot distro '$ALIAS' already exists and is not marked as Cinematic-owned; leaving it untouched." >&2; return 3; }
  else
    printf 'alias=%s\nprivate=%s\nstate=installing\ncreated=%s\n' "$ALIAS" "$PRIVATE" "$(date -u +%FT%TZ)" > "$proot_marker.tmp"
    chmod 600 "$proot_marker.tmp"; mv "$proot_marker.tmp" "$proot_marker"
    proot_install_named
    printf 'alias=%s\nprivate=%s\nstate=ready\ncreated=%s\n' "$ALIAS" "$PRIVATE" "$(date -u +%FT%TZ)" > "$proot_marker.tmp"
    chmod 600 "$proot_marker.tmp"; mv "$proot_marker.tmp" "$proot_marker"
  fi
  if [[ "$ARCH" == amd64 ]]; then
    proot-distro login "$ALIAS" -- /bin/sh -c 'mkdir -p /opt/cinematic /app/web /app/config /media; touch /opt/cinematic/cinematic-gateway /tmp/cinematic-loopback-jellyfin.py'
  fi
}
prepare_jellyfin() {
  local mode='' prior_mode='' prior_bind=127.0.0.1
  if [[ -r "$CONFIG/server.env" ]]; then
    source "$CONFIG/server.env"
    prior_mode="${CINEMATIC_MODE:-}"
    prior_bind="${CINEMATIC_BIND:-127.0.0.1}"
    ALIAS="${CINEMATIC_PROOT_ALIAS:-$ALIAS}"
  fi
  if curl -fsS --max-time 2 http://127.0.0.1:8096/health >/dev/null 2>&1; then
    if [[ "$prior_mode" == native || "$prior_mode" == proot || "$prior_mode" == external ]]; then
      mode="$prior_mode"
      echo "Existing Cinematic Jellyfin ($mode) detected; its configuration and data will be preserved."
    else
      mode=external
      echo 'Existing Jellyfin on 127.0.0.1:8096 detected; it will not be reconfigured.'
    fi
  else
    if [[ "$prior_mode" == external ]]; then
      echo 'The configured external Jellyfin is unavailable; leaving its endpoint and data unchanged. Repair connectivity, then rerun.' >&2
      return 2
    elif [[ "$prior_mode" == proot ]] && cinematic_proot_owned "$proot_marker" "$ALIAS" "$PRIVATE" && proot-distro list -q 2>/dev/null | grep -Fxq "$ALIAS"; then
      mode=proot
      echo 'Reusing the existing Cinematic-owned Debian PRoot Jellyfin and private data directories.'
    elif [[ "$prior_mode" == native ]] && command -v jellyfin >/dev/null && bash "$ROOT/scripts/termux-manager.sh" _probe-native; then
      mode=native
      echo 'Existing native Cinematic Jellyfin passed its startup health check.'
    fi
    if [[ -z "$mode" ]] && apt-cache show jellyfin-server 2>/dev/null | grep -q '^Package: jellyfin-server$'; then
      echo 'Native Jellyfin package candidate detected.'
      if pkg install -y jellyfin-server jellyfin-ffmpeg && command -v jellyfin >/dev/null; then
        python "$PRIVATE/bin/loopback-jellyfin.py" "$PRIVATE/jellyfin/config/network.xml"
        if bash "$ROOT/scripts/termux-manager.sh" _probe-native; then mode=native; fi
      fi
    elif [[ -z "$mode" ]]; then
      echo 'No verified native Jellyfin package is installed in the configured Termux repositories.'
    fi
  fi
  if [[ -z "$mode" ]]; then
    echo 'Selecting Debian PRoot Jellyfin fallback.'
    ensure_proot_container
    echo 'Installing Jellyfin packages in Debian PRoot. The first apt setup can take several minutes; progress will appear below.'
    proot-distro login --bind "$MEDIA:/media" --bind "$PRIVATE/jellyfin/data:/var/lib/jellyfin" \
      --bind "$PRIVATE/jellyfin/config:/etc/jellyfin" --bind "$PRIVATE/jellyfin/cache:/var/cache/jellyfin" "$ALIAS" -- /bin/bash -c '
      set -euo pipefail
      export DEBIAN_FRONTEND=noninteractive
      apt-get update
      apt-get install -y ca-certificates curl gnupg python3
      cd /tmp
      curl -fsSLO https://repo.jellyfin.org/install-debuntu.sh
      curl -fsSLO https://repo.jellyfin.org/install-debuntu.sh.sha256sum
      sha256sum -c install-debuntu.sh.sha256sum
      bash ./install-debuntu.sh
      apt-get update
      old_policy=""
      if [ -e /usr/sbin/policy-rc.d ]; then cp -a /usr/sbin/policy-rc.d /tmp/cinematic-policy-rc.d; old_policy=1; fi
      printf "#!/bin/sh\\nexit 101\\n" > /usr/sbin/policy-rc.d; chmod 755 /usr/sbin/policy-rc.d
      restore_policy() { if [ -n "$old_policy" ]; then cp -a /tmp/cinematic-policy-rc.d /usr/sbin/policy-rc.d; else rm -f /usr/sbin/policy-rc.d; fi; }
      trap restore_policy EXIT
      apt-get install -y jellyfin
      restore_policy; trap - EXIT
      command -v jellyfin
      command -v ffmpeg >/dev/null || test -x /usr/lib/jellyfin-ffmpeg/ffmpeg
    '
    python "$PRIVATE/bin/loopback-jellyfin.py" "$PRIVATE/jellyfin/config/network.xml"
    mode=proot
  fi
  local gateway_mode=android
  if [[ "$ARCH" == amd64 ]]; then
    gateway_mode=proot
    ensure_proot_container
  fi
  local bind=127.0.0.1
  [[ "$mode" == external ]] && bind=0.0.0.0
  [[ "$prior_mode" == native || "$prior_mode" == proot ]] && bind="$prior_bind"
  cat > "$CONFIG/server.env.tmp" <<EOF2
CINEMATIC_ROOT=$(printf '%q' "$ROOT")
CINEMATIC_PRIVATE=$(printf '%q' "$PRIVATE")
CINEMATIC_MEDIA=$(printf '%q' "$MEDIA")
CINEMATIC_MODE=$(printf '%q' "$mode")
CINEMATIC_GATEWAY_MODE=$(printf '%q' "$gateway_mode")
CINEMATIC_PROOT_ALIAS=$(printf '%q' "$ALIAS")
CINEMATIC_PORT=8080
CINEMATIC_BIND=$bind
CINEMATIC_JELLYFIN_URL=http://127.0.0.1:8096
CINEMATIC_TAILSCALE_IP=''
EOF2
  chmod 600 "$CONFIG/server.env.tmp"; mv -f "$CONFIG/server.env.tmp" "$CONFIG/server.env"
  cat > "$PREFIX/bin/cinematic.tmp" <<EOF2
#!/data/data/com.termux/files/usr/bin/bash
source '$CONFIG/server.env'
exec bash "\$CINEMATIC_ROOT/scripts/termux-manager.sh" "\$@"
EOF2
  chmod 700 "$PREFIX/bin/cinematic.tmp"; mv -f "$PREFIX/bin/cinematic.tmp" "$PREFIX/bin/cinematic"
  [[ "$mode" != external ]] || echo 'External Jellyfin mode selected; Cinematic will use the existing healthy server.'
}
jellyfin_stage_valid() {
  [[ -r "$CONFIG/server.env" && -x "$PREFIX/bin/cinematic" ]] || return 1
  source "$CONFIG/server.env"
  case "${CINEMATIC_MODE:-}" in
    external) curl -fsS --max-time 2 http://127.0.0.1:8096/health >/dev/null 2>&1 && gateway_runtime_valid ;;
    native) command -v jellyfin >/dev/null 2>&1 && gateway_runtime_valid ;;
    proot) cinematic_proot_owned "$proot_marker" "${CINEMATIC_PROOT_ALIAS:-$ALIAS}" "$PRIVATE" && \
      proot-distro list -q 2>/dev/null | grep -Fxq "${CINEMATIC_PROOT_ALIAS:-$ALIAS}" && \
      proot-distro login "${CINEMATIC_PROOT_ALIAS:-$ALIAS}" -- /bin/bash -c 'command -v jellyfin >/dev/null 2>&1 && { command -v ffmpeg >/dev/null 2>&1 || test -x /usr/lib/jellyfin-ffmpeg/ffmpeg; }' ;;
    *) return 1 ;;
  esac
}
gateway_runtime_valid() {
  [[ "${CINEMATIC_GATEWAY_MODE:-android}" != proot ]] || \
    { cinematic_proot_owned "$proot_marker" "${CINEMATIC_PROOT_ALIAS:-$ALIAS}" "$PRIVATE" && proot-distro list -q 2>/dev/null | grep -Fxq "${CINEMATIC_PROOT_ALIAS:-$ALIAS}"; }
}
jellyfin_key="$(stage_key "$ALIAS:$PRIVATE:$(command -v proot-distro || true):$(command -v jellyfin || true):$(file_key "$ROOT/scripts/install-termux.sh" "$ROOT/scripts/termux-manager.sh" "$ROOT/scripts/setup-jellyfin.py")")"
stage 08 'Jellyfin detection and deployment' "$jellyfin_key" jellyfin_stage_valid prepare_jellyfin

start_and_verify() {
  # Do not stop a working service until all build products and configuration exist.
  source "$CONFIG/server.env"
  if [[ -r "$PRIVATE/run/supervisor.pid" ]] && cinematic_pid_matches "$(cat "$PRIVATE/run/supervisor.pid")" 'termux-manager.sh _supervise'; then
    bash "$ROOT/scripts/termux-manager.sh" restart
  else
    bash "$ROOT/scripts/termux-manager.sh" start
  fi
  local healthy=0
  for _ in {1..45}; do
    if curl -fsS --max-time 2 "http://127.0.0.1:${CINEMATIC_PORT}/healthz" >/dev/null 2>&1; then healthy=1; break; fi
    sleep 2
  done
  ((healthy)) || { echo 'Gateway/Jellyfin health check failed. Run cinematic doctor and cinematic logs.' >&2; return 1; }
  if [[ "$CINEMATIC_MODE" != external ]]; then
    if [[ -t 0 ]]; then bash "$ROOT/scripts/termux-manager.sh" setup
    else echo 'First-run account setup is not interactive here; open http://127.0.0.1:8080/admin on the phone, complete setup, then run cinematic setup.'; fi
  fi
}
service_key="$(stage_key "$(file_key "$CONFIG/server.env" "$PRIVATE/bin/cinematic-gateway" "$ROOT/scripts/termux-manager.sh" "$ROOT/scripts/setup-jellyfin.py")$(file_key_tree "$ROOT/dist")")"
stage 09 'Service startup and HTTP health verification' "$service_key" 'curl -fsS --max-time 2 http://127.0.0.1:8080/healthz >/dev/null' start_and_verify

network_summary() {
  source "$CONFIG/server.env"
  local local_ip tail_ip
  local_ip="$(ip -4 -o addr show scope global 2>/dev/null | awk '$4 !~ /^127\./ && $4 !~ /^169\.254\./ {sub(/\/.*/,"",$4); print $4; exit}')"
  tail_ip="$(ip -4 -o addr show scope global 2>/dev/null | awk '$4 ~ /^100\./ {sub(/\/.*/,"",$4); print $4; exit}')"
  if [[ -z "$tail_ip" && -n "${CINEMATIC_TAILSCALE_IP:-}" ]]; then tail_ip="$CINEMATIC_TAILSCALE_IP"; fi
  if [[ -z "$tail_ip" && -t 0 ]]; then
    echo 'Install/sign in to the official Tailscale Android app and approve its VPN permission; Linux Tailscale daemons do not work in unrooted Termux/PRoot.'
    read -r -p 'Tailscale IPv4 (100.64.0.0/10, Enter to skip): ' tail_ip
    if [[ -n "$tail_ip" ]] && cinematic_valid_tailscale_ip "$tail_ip"; then
      python - "$CONFIG/server.env" "$tail_ip" <<'PY'
from pathlib import Path
import sys
p=Path(sys.argv[1]); lines=p.read_text().splitlines(); key='CINEMATIC_TAILSCALE_IP='
lines=[key+"'"+sys.argv[2]+"'" if x.startswith(key) else x for x in lines]
p.write_text('\n'.join(lines)+'\n'); p.chmod(0o600)
PY
    else tail_ip=''; fi
  fi
  echo
  echo 'Cinematic installation is healthy. Disable battery optimization for Termux for better background operation; Android can still stop it.'
  echo "Local device URL : http://127.0.0.1:$CINEMATIC_PORT"
  if [[ "$CINEMATIC_BIND" == 0.0.0.0 && -n "$local_ip" ]] && curl -fsS --max-time 2 "http://${local_ip}:${CINEMATIC_PORT}/healthz" >/dev/null 2>&1; then
    echo "Wi-Fi URL        : http://${local_ip}:$CINEMATIC_PORT"
    echo "TV interface     : http://${local_ip}:$CINEMATIC_PORT/tv"
    echo "Administration   : http://${local_ip}:$CINEMATIC_PORT/admin"
  fi
  if [[ "$CINEMATIC_BIND" == 0.0.0.0 && -n "$tail_ip" ]] && curl -fsS --max-time 3 "http://${tail_ip}:${CINEMATIC_PORT}/healthz" >/dev/null 2>&1; then
    echo "Tailscale URL    : http://${tail_ip}:$CINEMATIC_PORT"
  elif [[ "$CINEMATIC_BIND" == 0.0.0.0 ]]; then
    echo 'Tailscale        : not detected/reachable; install the official Android app, connect, then run cinematic network.'
  fi
  echo "Media directory  : $MEDIA"
  echo "Install log      : $LOG"
  echo 'Commands         : cinematic start | stop | restart | status | logs | doctor | network | scan | setup | backup | boot-enable'
}
network_summary

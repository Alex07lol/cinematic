#!/data/data/com.termux/files/usr/bin/bash
set -Eeuo pipefail
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
source "$ROOT/scripts/termux-lib.sh"
CONFIG="$HOME/.config/cinematic/server.env"
[[ -r "$CONFIG" ]] && source "$CONFIG"
PRIVATE="${CINEMATIC_PRIVATE:-$HOME/.local/share/cinematic}"
MODE="${CINEMATIC_MODE:-native}"
MEDIA="${CINEMATIC_MEDIA:-$HOME/storage/shared/Cinematic}"
JF_URL="${CINEMATIC_JELLYFIN_URL:-http://127.0.0.1:8096}"
PORT="${CINEMATIC_PORT:-8080}"
BIND="${CINEMATIC_BIND:-127.0.0.1}"
PROOT_ALIAS="${CINEMATIC_PROOT_ALIAS:-cinematic}"
GATEWAY_MODE="${CINEMATIC_GATEWAY_MODE:-android}"
PROOT_MARKER="$PRIVATE/state/proot-owner"
RUN="$PRIVATE/run"; LOG="$PRIVATE/logs"
mkdir -p "$RUN" "$LOG" "$PRIVATE/config" "$PRIVATE/state"
chmod 700 "$PRIVATE/config" "$PRIVATE/state"
pid_matches() { cinematic_pid_matches "$@"; }

port_available() {
  if command -v ss >/dev/null 2>&1; then
    local listeners status
    listeners="$(ss -H -ltn "sport = :$1" 2>/dev/null)"; status=$?
    if (( status == 0 )); then [[ -z "$listeners" ]]; return; fi
  fi
  local port_hex procfile
  port_hex="$(printf '%04X' "$1")"
  for procfile in /proc/net/tcp /proc/net/tcp6; do
    if [[ -r "$procfile" ]] && awk -v port="$port_hex" 'NR>1 {n=split($2,a,":"); if(n==2 && toupper(a[2])==port) found=1} END {exit !found}' "$procfile"; then
      return 1
    fi
  done
  local code
  code="$(curl -sS --max-time 2 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$1/" 2>/dev/null || true)"
  [[ -z "$code" || "$code" == 000 ]]
}

native_server() {
  local ffmpeg=''
  # Termux installs the .NET runtime under $PREFIX/lib/dotnet. Jellyfin's
  # apphost otherwise searches the Linux default path ($PREFIX/share/dotnet)
  # and fails with "You must install .NET" even when the runtime is installed.
  if [[ -d "$PREFIX/lib/dotnet" ]]; then
    export DOTNET_ROOT="$PREFIX/lib/dotnet"
    case "$(uname -m)" in
      aarch64|arm64) export DOTNET_ROOT_ARM64="$DOTNET_ROOT" ;;
      x86_64|amd64) export DOTNET_ROOT_X64="$DOTNET_ROOT" ;;
    esac
  fi
  for candidate in "$PREFIX/opt/jellyfin/bin/ffmpeg" "$PREFIX/bin/ffmpeg" "$PREFIX/lib/jellyfin-ffmpeg/ffmpeg"; do [[ -x "$candidate" ]] && ffmpeg="$candidate" && break; done
  local data_dir="${CINEMATIC_PROBE_DIR:-$PRIVATE/jellyfin}/data"
  local config_dir="${CINEMATIC_PROBE_DIR:-$PRIVATE/jellyfin}/config"
  local cache_dir="${CINEMATIC_PROBE_DIR:-$PRIVATE/jellyfin}/cache"
  local args=(--datadir "$data_dir" --configdir "$config_dir" --cachedir "$cache_dir")
  [[ -n "$ffmpeg" ]] && args+=(--ffmpeg "$ffmpeg")
  exec jellyfin "${args[@]}"
}

proot_server() {
  cinematic_proot_owned "$PROOT_MARKER" "$PROOT_ALIAS" "$PRIVATE" || { echo 'Refusing to start an unowned PRoot distribution.' >&2; return 3; }
  exec proot-distro login --bind "$MEDIA:/media" --bind "$PRIVATE/jellyfin/data:/var/lib/jellyfin" \
    --bind "$PRIVATE/jellyfin/config:/etc/jellyfin" --bind "$PRIVATE/jellyfin/cache:/var/cache/jellyfin" "$PROOT_ALIAS" -- jellyfin \
    --datadir /var/lib/jellyfin --configdir /etc/jellyfin --cachedir /var/cache/jellyfin
}

gateway_server() {
  if [[ "$GATEWAY_MODE" == proot ]]; then
    cinematic_proot_owned "$PROOT_MARKER" "$PROOT_ALIAS" "$PRIVATE" || { echo 'Refusing to run gateway inside an unowned PRoot distribution.' >&2; return 3; }
    exec proot-distro login --bind "$ROOT/dist:/app/web" --bind "$PRIVATE/config:/app/config" \
      --bind "$MEDIA:/media" --bind "$PRIVATE/bin/cinematic-gateway:/opt/cinematic/cinematic-gateway" "$PROOT_ALIAS" -- \
      env "LISTEN_ADDR=$BIND:$PORT" STATIC_DIR=/app/web "JELLYFIN_URL=$JF_URL" MEDIA_DIR=/media \
      CINEMATIC_CONFIG_DIR=/app/config /opt/cinematic/cinematic-gateway
  fi
  local static_dir="$ROOT/dist"
  # When the checkout lives in Android shared storage, the installer builds
  # from its private-storage copy (shared storage cannot host node_modules).
  # Serve that compiled output while keeping build artifacts off shared media.
  [[ -f "$PRIVATE/source/dist/index.html" ]] && static_dir="$PRIVATE/source/dist"
  exec env "LISTEN_ADDR=$BIND:$PORT" "STATIC_DIR=$static_dir" "JELLYFIN_URL=$JF_URL" \
    "MEDIA_DIR=$MEDIA" "CINEMATIC_CONFIG_DIR=$PRIVATE/config" "$PRIVATE/bin/cinematic-gateway"
}

probe_native() {
  local probe_dir
  probe_dir="$(mktemp -d "$RUN/native-probe.XXXXXX")"
  mkdir -p "$probe_dir/data" "$probe_dir/config" "$probe_dir/cache"
  CINEMATIC_PROBE_DIR="$probe_dir" native_server >>"$LOG/jellyfin.log" 2>&1 &
  local pid=$! healthy=0
  for _ in {1..30}; do
    if curl -fsS --max-time 2 http://127.0.0.1:8096/health >/dev/null 2>&1; then healthy=1; break; fi
    kill -0 "$pid" 2>/dev/null || break
    sleep 2
  done
  kill "$pid" 2>/dev/null || true
  # Jellyfin may take a while to flush its database on shutdown. Keep the
  # health probe bounded so a successful probe cannot strand the installer.
  for _ in {1..10}; do
    kill -0 "$pid" 2>/dev/null || break
    sleep 1
  done
  kill -9 "$pid" 2>/dev/null || true
  wait "$pid" 2>/dev/null || true
  rm -rf "$probe_dir"
  if (( healthy )); then echo 'Native Jellyfin passed its HTTP health check.'; return 0; fi
  echo 'Native Jellyfin did not pass its HTTP health check; using PRoot if available.' >&2
  return 1
}

if [[ "${1:-}" == _probe-native ]]; then probe_native; exit $?; fi

supervise() {
  local server_pid='' gateway_pid='' server_retry=1 gateway_retry=1 server_started=0 gateway_started=0
  stop_children() {
    [[ -n "$server_pid" ]] && kill "$server_pid" 2>/dev/null || true
    [[ -n "$gateway_pid" ]] && kill "$gateway_pid" 2>/dev/null || true
    [[ -n "$server_pid" ]] && wait "$server_pid" 2>/dev/null || true
    [[ -n "$gateway_pid" ]] && wait "$gateway_pid" 2>/dev/null || true
    if [[ "$MODE" == proot || "$GATEWAY_MODE" == proot ]] && command -v proot-distro >/dev/null 2>&1 && cinematic_proot_owned "$PROOT_MARKER" "$PROOT_ALIAS" "$PRIVATE"; then proot-distro kill "$PROOT_ALIAS" >/dev/null 2>&1 || true; fi
    command -v termux-wake-unlock >/dev/null 2>&1 && termux-wake-unlock || true
    rm -f "$RUN/supervisor.pid" "$RUN/jellyfin.pid" "$RUN/gateway.pid"
  }
  trap stop_children EXIT
  trap 'exit 0' TERM INT HUP
  echo $$ > "$RUN/supervisor.pid"
  if command -v termux-wake-lock >/dev/null 2>&1; then termux-wake-lock || true; fi
  for logfile in "$LOG/gateway.log" "$LOG/jellyfin.log"; do
    if [[ -f "$logfile" ]] && (( $(wc -c < "$logfile") > 5242880 )); then
      [[ ! -f "$logfile.1" ]] || mv -f "$logfile.1" "$logfile.2"
      mv -f "$logfile" "$logfile.1"
    fi
  done
  while :; do
    if [[ "$MODE" != external ]] && [[ -n "$server_pid" ]] && ! kill -0 "$server_pid" 2>/dev/null; then
      (( SECONDS - server_started > 30 )) && server_retry=1
      server_pid=''; sleep "$server_retry"; (( server_retry < 60 )) && server_retry=$((server_retry * 2));
    fi
    if [[ -z "$server_pid" && "$MODE" != external ]]; then
      if [[ "$MODE" == native ]]; then native_server >>"$LOG/jellyfin.log" 2>&1 & else proot_server >>"$LOG/jellyfin.log" 2>&1 & fi
      server_pid=$!; server_started=$SECONDS; echo "$server_pid" > "$RUN/jellyfin.pid"
    fi
    if [[ -n "$gateway_pid" ]] && ! kill -0 "$gateway_pid" 2>/dev/null; then
      (( SECONDS - gateway_started > 30 )) && gateway_retry=1
      gateway_pid=''; sleep "$gateway_retry"; (( gateway_retry < 60 )) && gateway_retry=$((gateway_retry * 2));
    fi
    if [[ -z "$gateway_pid" ]]; then
      gateway_server >>"$LOG/gateway.log" 2>&1 &
      gateway_pid=$!; gateway_started=$SECONDS; echo "$gateway_pid" > "$RUN/gateway.pid"
    fi
    sleep 5
  done
}

start_service() {
  if [[ -f "$RUN/supervisor.pid" ]] && pid_matches "$(cat "$RUN/supervisor.pid")" 'termux-manager.sh _supervise'; then echo 'Cinematic is already running.'; return 0; fi
  rm -f "$RUN/supervisor.pid" "$RUN/jellyfin.pid" "$RUN/gateway.pid"
  [[ -x "$PRIVATE/bin/cinematic-gateway" ]] || { echo 'Gateway is missing; rerun bash install.sh.' >&2; return 2; }
  if ! port_available "$PORT"; then echo "Port $PORT is already in use. Stop the conflicting service or set CINEMATIC_PORT in $CONFIG and restart." >&2; return 2; fi
  nohup bash "$ROOT/scripts/termux-manager.sh" _supervise >/dev/null 2>&1 &
  local pid=$!
  for _ in {1..20}; do
    [[ -f "$RUN/supervisor.pid" ]] && break
    sleep 0.25
  done
  [[ -f "$RUN/supervisor.pid" ]] && pid_matches "$(cat "$RUN/supervisor.pid")" 'termux-manager.sh _supervise' || { echo "Supervisor failed to start; inspect $LOG." >&2; return 1; }
  local healthy=0
  for _ in {1..30}; do
    if curl -fsS --max-time 2 "http://127.0.0.1:$PORT/healthz" >/dev/null 2>&1; then healthy=1; break; fi
    sleep 1
  done
  if (( ! healthy )); then echo "Gateway did not become healthy; inspect $LOG/gateway.log and $LOG/jellyfin.log." >&2; return 1; fi
  echo 'Cinematic supervisor and gateway are healthy.'
}

stop_service() {
  if [[ ! -f "$RUN/supervisor.pid" ]] || ! pid_matches "$(cat "$RUN/supervisor.pid")" 'termux-manager.sh _supervise'; then
    rm -f "$RUN/supervisor.pid" "$RUN/jellyfin.pid" "$RUN/gateway.pid"
    if [[ "$MODE" == proot || "$GATEWAY_MODE" == proot ]] && command -v proot-distro >/dev/null 2>&1 && cinematic_proot_owned "$PROOT_MARKER" "$PROOT_ALIAS" "$PRIVATE"; then proot-distro kill "$PROOT_ALIAS" >/dev/null 2>&1 || true; fi
    echo 'Cinematic is stopped.'; return 0
  fi
  local pid; pid="$(cat "$RUN/supervisor.pid")"
  kill -TERM "$pid" 2>/dev/null || true
  for _ in {1..40}; do pid_matches "$pid" 'termux-manager.sh _supervise' || break; sleep 0.25; done
  if pid_matches "$pid" 'termux-manager.sh _supervise'; then echo 'Supervisor did not stop cleanly; inspect cinematic logs.' >&2; return 1; fi
  rm -f "$RUN/supervisor.pid" "$RUN/jellyfin.pid" "$RUN/gateway.pid"
  echo 'Cinematic stopped.'
}

case "${1:-help}" in
  _supervise) supervise ;;
  start) start_service ;;
  stop) stop_service ;;
  restart) stop_service; start_service ;;
  status)
      if [[ -f "$RUN/supervisor.pid" ]] && pid_matches "$(cat "$RUN/supervisor.pid")" 'termux-manager.sh _supervise'; then
      echo "Supervisor: running (pid $(cat "$RUN/supervisor.pid")); mode: $MODE"
    else echo 'Supervisor: stopped'; fi
    for service in jellyfin gateway; do
      if curl -fsS --max-time 2 "http://127.0.0.1:$([[ "$service" == jellyfin ]] && echo 8096 || echo "$PORT")/$([[ "$service" == jellyfin ]] && echo health || echo healthz)" >/dev/null 2>&1; then echo "$service: healthy"; else echo "$service: unavailable"; fi
    done
    echo "Media: $MEDIA" ;;
  logs)
    if [[ "${2:-}" == gateway ]]; then tail -n 200 -f "$LOG/gateway.log"; elif [[ "${2:-}" == jellyfin ]]; then tail -n 200 -f "$LOG/jellyfin.log"; else tail -n 100 "$LOG/gateway.log" "$LOG/jellyfin.log" 2>/dev/null || true; fi ;;
  doctor)
    printf 'Platform: Android / '; cinematic_arch "$(uname -m)" || uname -m
    printf 'Termux prefix: %s\nProject: %s\nJellyfin mode: %s\nGateway mode: %s\n' "${PREFIX:-unknown}" "$ROOT" "$MODE" "$GATEWAY_MODE"
    printf 'Node.js: '; node --version 2>/dev/null || echo missing
    printf 'npm: '; npm --version 2>/dev/null || echo missing
    printf 'Go: '; go version 2>/dev/null || echo missing
    df -h "$HOME" "$MEDIA" 2>/dev/null || df -h "$HOME"
    if [[ -r /proc/meminfo ]]; then awk '/MemAvailable:/ {printf "Available RAM: %.0f MiB\n", $2/1024}' /proc/meminfo; fi
    command -v jellyfin >/dev/null 2>&1 && echo 'Native Jellyfin binary: found' || echo 'Native Jellyfin binary: not installed (PRoot may be active)'
    command -v ffmpeg >/dev/null 2>&1 && ffmpeg -version | head -n 1 || echo 'Host FFmpeg: not found'
    if [[ "$MODE" == proot ]]; then
      if cinematic_proot_owned "$PROOT_MARKER" "$PROOT_ALIAS" "$PRIVATE"; then echo "PRoot ownership: verified ($PROOT_ALIAS)"; else echo 'PRoot ownership: missing or mismatched; manager will not terminate that distribution.'; fi
    fi
    curl -fsS --max-time 2 http://127.0.0.1:8096/health >/dev/null && echo 'Jellyfin HTTP health: healthy' || echo 'Jellyfin HTTP health: failed (check cinematic logs jellyfin)'
    curl -fsS --max-time 2 "http://127.0.0.1:$PORT/healthz" >/dev/null && echo 'Gateway health: healthy' || echo 'Gateway health: failed (check cinematic logs gateway)'
    echo 'Hardware transcoding is not assumed on Android; Direct Play is recommended.'
    echo 'For background use, disable Android battery optimization for Termux and keep the wake lock enabled.' ;;
  network)
    if [[ "$BIND" == 127.0.0.1 ]]; then echo 'Gateway binding: this device only (complete first-run setup with cinematic setup to enable LAN access).'; fi
    echo 'Local IPv4 addresses:'
    ip -4 -o addr show scope global 2>/dev/null | awk '{print "  " $2 " " $4}' || true
    if [[ -n "${CINEMATIC_TAILSCALE_IP:-}" ]]; then
      if [[ "$BIND" == 0.0.0.0 ]] && curl -fsS --max-time 3 "http://${CINEMATIC_TAILSCALE_IP}:$PORT/healthz" >/dev/null 2>&1; then
        echo "Tailscale: $CINEMATIC_TAILSCALE_IP (reachable)"
        echo "Cinematic: http://${CINEMATIC_TAILSCALE_IP}:$PORT"
      else
        echo "Tailscale address saved: $CINEMATIC_TAILSCALE_IP; gateway is not currently reachable at that address."
      fi
    elif command -v tailscale >/dev/null 2>&1 && tailscale ip -4 >/dev/null 2>&1; then
      detected_tail_ip="$(tailscale ip -4 | head -n 1)"
      if [[ "$BIND" == 0.0.0.0 ]] && curl -fsS --max-time 3 "http://${detected_tail_ip}:$PORT/healthz" >/dev/null 2>&1; then
        echo "Tailscale: $detected_tail_ip (reachable)"
        echo "Cinematic: http://${detected_tail_ip}:$PORT"
      else echo 'Tailscale is connected, but Cinematic is not reachable through it currently.'; fi
    else
      echo 'Tailscale on unrooted Android is provided by the official Android app, not by a daemon in Termux/PRoot.'
      echo 'Install: https://tailscale.com/download/android'
      if [[ -t 0 ]]; then
        read -r -p 'Phone Tailscale IPv4 (Enter to skip): ' manual_tail_ip
        if [[ -n "$manual_tail_ip" ]] && cinematic_valid_tailscale_ip "$manual_tail_ip"; then
          python - "$CONFIG" "$manual_tail_ip" <<'PY'
from pathlib import Path
import sys
path=Path(sys.argv[1]); lines=path.read_text().splitlines()
lines=["CINEMATIC_TAILSCALE_IP='"+sys.argv[2]+"'" if x.startswith("CINEMATIC_TAILSCALE_IP=") else x for x in lines]
path.write_text("\n".join(lines)+"\n")
PY
          echo "Cinematic: http://${manual_tail_ip}:$PORT"
        else
          echo 'That is not an IPv4 address in Tailscale range 100.64.0.0/10; no address was saved.'
        fi
      else
        echo 'Use the phone Tailscale IP with port 8080. If Android hides it from ip, run cinematic network interactively to enter it.'
      fi
    fi ;;
  scan)
    python "$ROOT/scripts/refresh-jellyfin.py" "$JF_URL" ;;
  setup)
    if [[ "$MODE" == external ]]; then echo 'The connected Jellyfin server owns its first-run setup; open its administration page.'; exit 2; fi
    setup_ready=0
    for _ in {1..45}; do
      if curl -fsS --max-time 2 "$JF_URL/health" >/dev/null 2>&1; then setup_ready=1; break; fi
      sleep 2
    done
    (( setup_ready )) || { echo 'Jellyfin is not ready for setup yet; the service is still starting. Retry: cinematic setup' >&2; exit 1; }
    CINEMATIC_MEDIA_ROOT="$MEDIA" python "$ROOT/scripts/setup-jellyfin.py" "http://127.0.0.1:$PORT/jellyfin"
    wizard_status='000'
    for _ in {1..45}; do
      wizard_status="$(curl -sS --max-time 3 -o /dev/null -w '%{http_code}' "$JF_URL/Startup/Configuration" || true)"
      # Jellyfin versions differ after the initial wizard: some return 404
      # when the startup endpoint is gone, while others require auth (401).
      [[ "$wizard_status" == 200 || "$wizard_status" == 401 || "$wizard_status" == 404 ]] && break
      sleep 2
    done
    if [[ "$wizard_status" == 401 || "$wizard_status" == 404 ]]; then
      if [[ "$BIND" == 127.0.0.1 ]]; then
        sed -i 's/^CINEMATIC_BIND=.*/CINEMATIC_BIND=0.0.0.0/' "$CONFIG"
        echo 'First-run setup completed. Enabling LAN access.'
        stop_service; exec bash "$ROOT/scripts/termux-manager.sh" start
      fi
    else
      echo "Jellyfin setup is incomplete (HTTP $wizard_status). The gateway remains available only on this device." >&2
      exit 1
    fi ;;
  backup)
    backup_dir="$PRIVATE/backups"
    mkdir -p "$backup_dir"; chmod 700 "$backup_dir"; stamp="$(date -u +%Y%m%dT%H%M%SZ)"
    was_running=0
    if [[ -f "$RUN/supervisor.pid" ]] && pid_matches "$(cat "$RUN/supervisor.pid")" 'termux-manager.sh _supervise'; then was_running=1; fi
    if (( was_running )); then stop_service; fi
    restart_after_backup() { if (( was_running )); then start_service >/dev/null; fi; }
    trap restart_after_backup EXIT
    if [[ "$MODE" == proot ]]; then
      proot-distro backup "$PROOT_ALIAS" --output "$backup_dir/cinematic-proot-$stamp.tar.gz"
      tar -czf "$backup_dir/cinematic-termux-$stamp.tar.gz" \
        -C "$CONFIG" server.env -C "$PRIVATE" jellyfin -C "$backup_dir" "cinematic-proot-$stamp.tar.gz"
      rm -f "$backup_dir/cinematic-proot-$stamp.tar.gz"
    else
      tar -czf "$backup_dir/cinematic-termux-$stamp.tar.gz" \
        --exclude='cinematic/backups' --exclude='cinematic/logs' --exclude='cinematic/run' \
        -C "$HOME/.local/share" cinematic -C "$HOME/.config" cinematic
    fi
    trap - EXIT
    restart_after_backup
    echo "Backup created: $backup_dir/cinematic-termux-$stamp.tar.gz (media excluded)." ;;
  boot-enable)
    mkdir -p "$HOME/.termux/boot"
    cat > "$HOME/.termux/boot/cinematic" <<EOF
#!/data/data/com.termux/files/usr/bin/bash
sleep 10
"$PREFIX/bin/cinematic" start
EOF
    chmod 700 "$HOME/.termux/boot/cinematic"
    echo 'Termux:Boot start hook installed. Install the official Termux:Boot add-on and launch it once to grant boot permission.' ;;
  update) echo 'Use the project update instructions after backing up. Jellyfin package upgrades are not run automatically on Android.' ;;
  help|*)
    cat <<'EOF'
Cinematic for Termux
  start | stop | restart | status | logs [gateway|jellyfin]
  doctor | network | scan | setup | backup | boot-enable

Media files stay in Android shared storage. Jellyfin configuration and accounts
stay in Termux private storage. Android may still stop background services.
EOF
    [[ "${1:-help}" == help ]] || exit 2 ;;
esac

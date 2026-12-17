#!/data/data/com.termux/files/usr/bin/bash
# Small, side-effect-free helpers shared by the Termux installer and tests.

cinematic_arch() {
  case "${1:-$(uname -m)}" in
    aarch64|arm64) printf 'arm64\n' ;;
    x86_64|amd64) printf 'amd64\n' ;;
    *) return 2 ;;
  esac
}

cinematic_version_at_least() {
  local actual="${1#v}" required="${2#v}"
  awk -v actual="$actual" -v required="$required" 'BEGIN {
    split(actual, a, "."); split(required, r, ".");
    for (i=1; i<=3; i++) {
      av=a[i]+0; rv=r[i]+0;
      if (av>rv) exit 0; if (av<rv) exit 1;
    }
    exit 0
  }'
}

cinematic_valid_tailscale_ip() {
  python - "$1" <<'PY'
import ipaddress, sys
try:
    value = ipaddress.ip_address(sys.argv[1])
    raise SystemExit(0 if value.version == 4 and value in ipaddress.ip_network("100.64.0.0/10") else 1)
except ValueError:
    raise SystemExit(1)
PY
}

cinematic_pid_matches() {
  local pid="$1" expected="$2" actual
  [[ "$pid" =~ ^[0-9]+$ && -r "/proc/$pid/cmdline" ]] || return 1
  actual="$(tr '\0' ' ' < "/proc/$pid/cmdline" 2>/dev/null)" || return 1
  [[ "$actual" == *"$expected"* ]]
}

cinematic_proot_owned() {
  local marker="$1" alias="$2" private="$3"
  [[ -r "$marker" ]] || return 1
  # Marker values are data, not shell code.
  [[ "$(sed -n 's/^alias=//p' "$marker" | head -n 1)" == "$alias" &&
     "$(sed -n 's/^private=//p' "$marker" | head -n 1)" == "$private" ]]
}

cinematic_stage_is_current() {
  local marker="$1" key="$2"
  [[ -r "$marker" && "$(cat "$marker")" == "$key" ]]
}

cinematic_stage_mark_complete() {
  local marker="$1" key="$2"
  mkdir -p "$(dirname "$marker")"
  printf '%s\n' "$key" > "$marker.tmp"
  mv -f "$marker.tmp" "$marker"
}

cinematic_path_is_within() {
  local target="$1" root="$2" target_real root_real
  [[ -n "$target" && -n "$root" && -d "$target" && -d "$root" ]] || return 1
  case "$target/" in "$root/"*) return 0 ;; esac
  target_real="$(cd -- "$target" 2>/dev/null && pwd -P)" || return 1
  root_real="$(cd -- "$root" 2>/dev/null && pwd -P)" || return 1
  [[ "$target_real/" == "$root_real/"* ]]
}

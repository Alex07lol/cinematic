#!/usr/bin/env bash
set -Eeuo pipefail
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
source "$ROOT/scripts/termux-lib.sh"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

assert() { "$@" || { echo "FAIL: $*" >&2; exit 1; }; }
assert_eq() { [[ "$1" == "$2" ]] || { echo "FAIL: expected [$2], got [$1]" >&2; exit 1; }; }

assert_eq "$(cinematic_arch aarch64)" arm64
assert_eq "$(cinematic_arch arm64)" arm64
assert_eq "$(cinematic_arch x86_64)" amd64
assert_eq "$(cinematic_arch amd64)" amd64
if cinematic_arch i686; then echo 'FAIL: unsupported architecture accepted' >&2; exit 1; fi

assert cinematic_version_at_least 24.24.0 20.19.0
assert cinematic_version_at_least 1.24.0 1.24.0
if cinematic_version_at_least 1.23.9 1.24.0; then echo 'FAIL: outdated Go accepted' >&2; exit 1; fi

assert cinematic_valid_tailscale_ip 100.64.0.1
assert cinematic_valid_tailscale_ip 100.127.255.254
if cinematic_valid_tailscale_ip 192.168.1.20; then echo 'FAIL: LAN address accepted as Tailscale' >&2; exit 1; fi
if cinematic_valid_tailscale_ip 100.128.0.1; then echo 'FAIL: out-of-range address accepted' >&2; exit 1; fi

printf 'alias=cinematic\nprivate=%s\nstate=installing\n' "$tmp/private" > "$tmp/owner"
assert cinematic_proot_owned "$tmp/owner" cinematic "$tmp/private"
if cinematic_proot_owned "$tmp/owner" unrelated "$tmp/private"; then echo 'FAIL: mismatched alias ownership accepted' >&2; exit 1; fi
if cinematic_proot_owned "$tmp/owner" cinematic "$tmp/other"; then echo 'FAIL: mismatched private path ownership accepted' >&2; exit 1; fi

if cinematic_stage_is_current "$tmp/stages/frontend" source-hash-1; then echo 'FAIL: missing stage marker accepted' >&2; exit 1; fi
cinematic_stage_mark_complete "$tmp/stages/frontend" source-hash-1
assert cinematic_stage_is_current "$tmp/stages/frontend" source-hash-1
if cinematic_stage_is_current "$tmp/stages/frontend" source-hash-2; then echo 'FAIL: changed stage input did not invalidate marker' >&2; exit 1; fi
[[ ! -e "$tmp/stages/frontend.tmp" ]] || { echo 'FAIL: stage marker temporary file remains' >&2; exit 1; }

mkdir -p "$tmp/shared/Download/cinematic" "$tmp/private/project"
ln -s "$tmp/shared" "$tmp/shared-alias"
assert cinematic_path_is_within "$tmp/shared/Download/cinematic" "$tmp/shared"
assert cinematic_path_is_within "$tmp/shared/Download/cinematic" "$tmp/shared-alias"
if cinematic_path_is_within "$tmp/private/project" "$tmp/shared"; then echo 'FAIL: private checkout misclassified as shared storage' >&2; exit 1; fi

# Exercise the real dispatch and doctor parser in an isolated faux-Termux HOME.
TERMUX_VERSION=test PREFIX=/data/data/com.termux/files/usr HOME="$tmp/home" \
  bash "$ROOT/install.sh" --doctor > "$tmp/doctor.out"
grep -q 'Platform: Android' "$tmp/doctor.out"
grep -q 'Node.js:' "$tmp/doctor.out"
if TERMUX_VERSION=test PREFIX=/data/data/com.termux/files/usr HOME="$tmp/home2" \
  bash "$ROOT/install.sh" --unknown > "$tmp/unknown.out" 2>&1; then
  echo 'FAIL: unknown installer option accepted' >&2; exit 1
fi
grep -q 'Unknown installer option' "$tmp/unknown.out"
python3 "$ROOT/tests/termux/test_setup_jellyfin.py"

echo 'Termux helper tests: passed'

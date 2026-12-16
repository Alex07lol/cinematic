#!/usr/bin/env bash
set -Eeuo pipefail
if (( EUID == 0 )); then root_cmd() { "$@"; }
else command -v sudo >/dev/null || { echo 'Tailscale setup needs root or sudo.' >&2; exit 2; }; sudo -v; root_cmd() { sudo "$@"; }
fi

if ! command -v tailscale >/dev/null 2>&1; then
  echo 'Installing Tailscale using its official Linux installer.'
  curl -fsSL https://tailscale.com/install.sh | root_cmd bash
fi

if command -v systemctl >/dev/null 2>&1 && systemctl list-unit-files tailscaled.service >/dev/null 2>&1; then
  root_cmd systemctl enable --now tailscaled
fi

if tailscale status >/dev/null 2>&1; then
  echo 'Tailscale is already connected; its existing configuration was left in place.'
else
  echo 'Starting Tailscale. If this device is not authenticated, the CLI prints an official sign-in URL.'
  root_cmd tailscale up
fi

echo 'Tailscale status:'
tailscale status || true
if tailscale ip -4 >/dev/null 2>&1; then printf 'Tailscale IPv4: %s\n' "$(tailscale ip -4 | head -n 1)"; fi

local_url="${1:-}"
if [[ -n "$local_url" ]]; then
  current_serve="$(tailscale serve status 2>&1 || true)"
  if [[ -n "$current_serve" && "$current_serve" != *"No serve config"* && "$current_serve" != *"No serve configuration"* ]]; then
    echo 'An existing Tailscale Serve configuration was found and left unchanged.'
    printf '%s\n' "$current_serve"
  else
    echo 'Configuring HTTPS access through Tailscale Serve (tailnet only; Funnel is not used).'
    root_cmd tailscale serve --bg "$local_url"
  fi
fi

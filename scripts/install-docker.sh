#!/usr/bin/env bash
set -Eeuo pipefail

if (( EUID == 0 )); then
  root_cmd() { "$@"; }
else
  command -v sudo >/dev/null || { echo 'Installing Docker needs root or sudo. Install Docker Engine + Compose v2 manually.' >&2; exit 2; }
  sudo -v
  root_cmd() { sudo "$@"; }
fi

mode="${1:-}"
if [[ "$mode" == --tools-only ]]; then
  if [[ -r /etc/os-release ]]; then . /etc/os-release; else echo 'Cannot identify this Linux distribution.' >&2; exit 2; fi
  id_like=" ${ID_LIKE:-} "
  if command -v apt-get >/dev/null 2>&1; then root_cmd apt-get update; root_cmd apt-get install -y ca-certificates curl python3
  elif command -v dnf >/dev/null 2>&1; then root_cmd dnf install -y ca-certificates curl python3
  elif command -v pacman >/dev/null 2>&1; then root_cmd pacman -Sy --needed ca-certificates curl python
  else echo 'Install curl and Python 3 manually, then rerun.' >&2; exit 2; fi
  exit 0
fi

if [[ -r /etc/os-release ]]; then . /etc/os-release; else echo 'Cannot identify this Linux distribution.' >&2; exit 2; fi
arch="$(uname -m)"
case "$arch" in x86_64) docker_arch=amd64 ;; aarch64|arm64) docker_arch=arm64 ;; *) echo "Unsupported CPU architecture for this installer: $arch" >&2; exit 2 ;; esac

if command -v docker >/dev/null 2>&1; then
  if docker info >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then echo 'Docker Engine and Compose v2 are already available.'; exit 0; fi
  if ! docker info >/dev/null 2>&1; then
    if command -v systemctl >/dev/null 2>&1 && systemctl list-unit-files docker.service >/dev/null 2>&1; then root_cmd systemctl enable --now docker || true; fi
    if ! docker info >/dev/null 2>&1; then
      if command -v sudo >/dev/null 2>&1; then sudo docker info >/dev/null 2>&1 || { echo 'Docker is installed but its daemon is unavailable. Start the existing Docker service or Docker Desktop and rerun.' >&2; exit 2; }
      else echo 'Docker is installed but its daemon is unavailable. Start the existing Docker service or Docker Desktop and rerun.' >&2; exit 2; fi
    fi
    if docker compose version >/dev/null 2>&1; then exit 0; fi
  fi
  compose_only=1
else
  compose_only=0
fi

id_like=" ${ID_LIKE:-} "
apt_repo=""
apt_suite=""
if [[ "$ID" == ubuntu || "$id_like" == *' ubuntu '* ]]; then
  apt_repo=ubuntu
  apt_suite="${UBUNTU_CODENAME:-${VERSION_CODENAME:-}}"
elif [[ "$ID" == debian || "$ID" == raspbian || "$id_like" == *' debian '* ]]; then
  apt_repo=debian
  apt_suite="${VERSION_CODENAME:-}"
fi

install_apt() {
  [[ -n "$apt_suite" ]] || { echo 'Cannot determine the Ubuntu/Debian repository codename.' >&2; exit 2; }
  root_cmd apt-get update
  root_cmd apt-get install -y ca-certificates curl
  root_cmd install -m 0755 -d /etc/apt/keyrings
  root_cmd curl -fsSL "https://download.docker.com/linux/${apt_repo}/gpg" -o /etc/apt/keyrings/docker.asc
  root_cmd chmod a+r /etc/apt/keyrings/docker.asc
  printf 'deb [arch=%s signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/%s %s stable\n' "$docker_arch" "$apt_repo" "$apt_suite" | root_cmd tee /etc/apt/sources.list.d/docker.list >/dev/null
  root_cmd apt-get update
  if (( compose_only )); then root_cmd apt-get install -y docker-compose-plugin
  else root_cmd apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin; fi
}

install_fedora() {
  command -v dnf >/dev/null || { echo 'dnf is required for Fedora Docker installation.' >&2; exit 2; }
  root_cmd dnf install -y curl
  root_cmd install -d -m 0755 /etc/yum.repos.d
  if [[ ! -f /etc/yum.repos.d/docker-ce.repo ]]; then root_cmd curl -fsSL https://download.docker.com/linux/fedora/docker-ce.repo -o /etc/yum.repos.d/docker-ce.repo; fi
  if (( compose_only )); then root_cmd dnf install -y docker-compose-plugin curl python3
  else root_cmd dnf install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin curl; fi
}

install_arch() {
  command -v pacman >/dev/null || { echo 'pacman is required for Arch/CachyOS Docker installation.' >&2; exit 2; }
  if (( compose_only )); then root_cmd pacman -Sy --needed docker-compose curl python
  else root_cmd pacman -Sy --needed docker docker-compose curl python; fi
}

if [[ -n "$apt_repo" ]]; then install_apt
elif [[ "$ID" == fedora || "$id_like" == *' fedora '* || "$id_like" == *' rhel '* ]]; then install_fedora
elif [[ "$ID" == arch || "$ID" == cachyos || "$id_like" == *' arch '* ]]; then install_arch
else echo "Automatic Docker setup is not configured for ${PRETTY_NAME:-$ID}. Install Docker Engine and Compose v2, then rerun." >&2; exit 2
fi

if command -v systemctl >/dev/null 2>&1 && systemctl list-unit-files docker.service >/dev/null 2>&1; then
  root_cmd systemctl enable --now docker
elif command -v service >/dev/null 2>&1; then
  root_cmd service docker start
else
  echo 'Docker packages are installed, but this system has no recognized service manager to start dockerd.' >&2
  echo 'Start Docker manually, then rerun install.sh.' >&2
  exit 2
fi

if ! docker info >/dev/null 2>&1; then
  if command -v sudo >/dev/null 2>&1; then sudo docker info >/dev/null 2>&1 || { echo 'Docker daemon did not become available.' >&2; exit 2; }
  else echo 'Docker daemon did not become available.' >&2; exit 2; fi
fi
if ! docker compose version >/dev/null 2>&1 && command -v sudo >/dev/null 2>&1; then sudo docker compose version >/dev/null 2>&1 || true; fi
docker compose version >/dev/null 2>&1 || { echo 'Docker Compose v2 installation could not be verified.' >&2; exit 2; }
echo 'Docker Engine and Compose v2 are ready.'

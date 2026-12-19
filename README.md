# Cinematic

Cinematic is an independent, responsive web client for a personal Jellyfin library. Jellyfin remains the source of truth for users, metadata, favorites, watched state, and playback history. Cinematic does not ship sample catalog data or a replacement media database.

## Current release

This repository contains a working web client, a small Go static and reverse proxy gateway, and a Docker Compose deployment for Linux hosts. The browser application uses Jellyfin's documented REST API and supports Jellyfin 10.11 and 12 API shapes where they overlap. It does not yet implement the full cross-platform specification: see [platform support and limitations](docs/platform-support.md).

Open the no-login visual showcase at `/?preview=1`. It has working browse, search, details, and My List interactions. Its sample titles are illustrative; the regular `/` app still reads its catalog from Jellyfin.

Desktop preview (1366 × 768):

![Cinematic desktop visual preview](docs/screenshots/preview-desktop-1366x768.png)

Mobile preview (360 × 800):

![Cinematic mobile visual preview](docs/screenshots/preview-mobile-360x800.png)

### Quick start on Linux

On Ubuntu, Debian, Linux Mint, Raspberry Pi OS 64-bit, Fedora, Arch, and CachyOS (`x86_64`/ARM64), the installer can add Docker Engine and Compose v2 from the distribution's or Docker's package repository when they are missing. It asks before installing system packages and uses `sudo` when needed. It also checks disk/RAM, creates the media directories, and refuses to take over an unrelated `cinematic-jellyfin` container.

```bash
cd cinematic
bash install.sh
```

The installer prompts for the primary Jellyfin username and password without echoing or saving the password, completes Jellyfin's first-run wizard through its startup API, and adds Movies, TV Shows, Documentaries, Anime, Home Videos, and Incoming libraries. Copy files to the matching folders under `Media/`; Jellyfin scans them and Cinematic reads their metadata. `Incoming/` accepts mixed movies and episodes for a simple drop folder; files are scanned in place and are not automatically moved into the other folders.

### Android server with Termux

Install Termux from its official F-Droid or GitHub release, then clone the repository into shared storage and run the installer:

```bash
termux-setup-storage
git clone https://github.com/Alex07lol/cinematic.git
cd cinematic
bash install.sh
```

The installer builds in Termux private storage even when the checkout is under `Download/`. It prefers a healthy native Jellyfin package, sets the Termux .NET runtime path automatically, and uses Debian PRoot only when native Jellyfin is unavailable or fails its HTTP health check. On first setup, enter the administrator username and password at the Termux prompt. Android may stop background services unless battery restrictions are disabled; the installer cannot guarantee continuous operation.

The gateway serves the app on port 8080 and proxies Jellyfin under `/jellyfin`; Jellyfin's own administration screen is at `/admin`. On first setup the host binds to a detected private LAN address, or loopback if no RFC1918 address is found. The installer can install and authenticate Tailscale, then configure Tailscale Serve for HTTPS access inside the tailnet. It never enables Funnel. Sign in through the official authentication URL when requested.

Administrators can save an OpenRouter key from the account menu. The key is stored in the server's private `data/cinematic/openrouter.json` file with owner-only permissions. The local-network-only **Upload** button accepts movie files, streams them to temporary storage, samples a couple of frames with FFmpeg, and asks the selected OpenRouter vision model to identify the movie. The original video is not sent to OpenRouter. A configured image model can create an original poster after identification; image generation is optional and may incur separate OpenRouter charges. Cinematic places the movie under `Media/Movies/<title> (year)/` and reads its resolution from the video stream. Uploading a different resolution adds another edition; a second copy at the same resolution is rejected. The upload endpoint denies Tailscale IPv4/IPv6 clients and Tailscale Serve identity headers. Copying files into folders remains available as usual.

```bash
./cinematic status
./cinematic logs gateway
./cinematic logs jellyfin
./cinematic doctor
./cinematic backup
```

Set `CINEMATIC_PORT` and `CINEMATIC_BIND` in `.env` before installation to choose a port or bind address. The default install binds only to the detected private LAN interface. For remote access, use Tailscale Serve; the installer asks before installing or connecting Tailscale and preserves an existing Serve configuration.

### Development

```bash
npm install
npm run dev
```

The Vite development server proxies `/jellyfin` to `localhost:8096`. For a production build, run `npm run build`; the gateway serves the resulting `dist/` assets. Dependencies are pinned in `package.json` and `package-lock.json`.

During playback, the player offers Auto/original and source-bounded quality caps, audio track selection, embedded subtitles, 15-second skip controls, and remote subtitle search through Jellyfin subtitle providers. To search OpenSubtitles, install and configure its Jellyfin plugin and provider credentials in Jellyfin Dashboard > Plugins. Search results show provider release labels when available; a subtitle release label is not a guarantee that its timing matches your copy.

## Features in this release

- Cinematic dark responsive home, collection pages, detail pages, search, mobile layout, and a remote-oriented `/tv` presentation.
- Jellyfin Quick Connect sign-in without entering a username or password in Cinematic, per-user library queries, search, continue watching, favorites, watched state, and library refresh.
- Jellyfin playback-info negotiation, HTML video/HLS.js playback, resume position, start/progress/stop reporting, basic seek/volume/fullscreen/subtitle controls, and keyboard shortcuts.
- Local-network administrator uploads with streamed temporary files, FFprobe resolution inspection, OpenRouter frame-based title matching, duplicate-resolution checks, and optional generated posters.
- Same-origin Go gateway with Jellyfin reverse proxy, WebSocket and byte-range support from Go's reverse proxy, SPA routes, health endpoint, and security response headers.
- Docker Compose persistence for Jellyfin config/cache, media directories, service health checks, and restart policy.
- CLI commands for Compose lifecycle, logs, health checks, network status, library refresh, backups, updates, and safe container removal.

The app uses a normal Jellyfin user token. It never asks for or embeds Jellyfin's server API key. The token is kept in browser local storage so sign-in persists on that device; sign out removes it. Do not use Cinematic over untrusted plain HTTP networks.

### Android / Termux server

Install Termux from [F-Droid](https://f-droid.org/packages/com.termux/) or the [official GitHub releases](https://github.com/termux/termux-app/releases), clone this project, then run `bash install.sh`. The installer requests shared-storage permission and verifies read/write access, builds from the locked npm dependency file, checks a native Jellyfin package by starting it and probing `/health`, and installs Jellyfin in a dedicated Debian PRoot environment if the native package is unavailable or fails that check. The PRoot path verifies Jellyfin's repository installer checksum before running it. It creates `~/storage/shared/Cinematic/{Movies,TV Shows,Documentaries,Anime,Home Videos,Incoming}`; fresh Jellyfin setup scans each folder, including `Incoming` for mixed media. Files stay where you put them. Jellyfin config and accounts remain in Termux private storage. Allow at least 4 GiB of free Termux storage for the PRoot fallback and several metadata-heavy libraries; 2 GiB RAM is a practical minimum for light use, with Direct Play preferred. The gateway stays on loopback until the first-run wizard completes.

The app is served on port 8080. Use `cinematic status`, `cinematic logs`, `cinematic doctor`, `cinematic scan`, `cinematic setup`, `cinematic backup`, `cinematic boot-enable`, `cinematic start`, and `cinematic stop` to manage it. `boot-enable` writes a Termux:Boot hook; install the official Termux:Boot add-on and open it once. Disable Android battery optimization for Termux and keep the wake lock enabled for background playback. Android may still terminate background services, so uninterrupted phone-server uptime is not guaranteed.

Termux remains an experimental deployment target until the installer, playback, background behavior, storage permissions, and recovery flow have been exercised on physical Android devices. Cross-compilation and desktop checks do not establish Android production readiness.

The Termux installer uses Node.js 24 LTS and Go 1.24 or newer, pins TypeScript 6.0.3, and installs npm optional platform packages. It probes Rolldown in a child process and automatically installs the same-version WASI binding if the Android native addon is absent or crashes; the Vite build then forces that tested WASI path. The app uses Vite's default PostCSS transformer, so an unavailable optional Lightning CSS addon does not block compilation. On Android x86_64, the pure Go Linux/amd64 gateway runs inside the owned Debian PRoot because Go requires CGO for its Android/amd64 target. It compiles Go from `apps/gateway`, not the repository root. It creates resumable stages and writes details to `~/.local/share/cinematic/logs/install.log`. Re-running `bash install.sh` is safe; use `--resume`, `--repair`, `--rebuild-frontend`, `--rebuild-gateway`, `--doctor`, or `--verbose` to control the process. If the clone is under shared Android storage, the installer stages build sources in Termux private storage first.

The bundled shell helper checks can be run with `npm run test:termux`. The current environment can validate Linux builds and Android ARM64 Go cross-compilation, but cannot execute an Android binary or verify Termux repository packages on a physical phone. Native Termux dependency availability is therefore checked again at install time; Jellyfin must pass a live HTTP health probe or the installer selects its owned Debian PRoot deployment.

On an unrooted phone, Tailscale connectivity comes from the official Android Tailscale app and its VPN permission. Install it from [tailscale.com/download/android](https://tailscale.com/download/android), sign into the same tailnet as your clients, then open the phone's Tailscale IP on port 8080. The Termux installer does not run a Linux Tailscale daemon inside PRoot.

## License

The project code is MIT licensed. Jellyfin and included dependencies retain their own licenses. This project is independent and is not affiliated with Jellyfin.

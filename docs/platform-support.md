# Platform support and implementation status

## Current deployable target

The installer currently supports Docker Compose v2 on Linux `x86_64` and `aarch64`. It can install Docker Engine/Compose and basic tools on Ubuntu, Debian, Linux Mint, Raspberry Pi OS 64-bit, Fedora, Arch, and CachyOS, with elevated permission and package installation confirmation. The Jellyfin image and application services persist to `data/jellyfin`, `data/jellyfin/cache`, and `Media/`. Media is mounted read-only into Jellyfin in this release; the in-app resumable upload service is not implemented.

On a fresh Jellyfin container, the installer uses Jellyfin's Startup API to set server defaults, prompt for a primary user, complete first-run configuration, and add the five standard libraries. Password entry is hidden and credentials are not written to disk. On an already configured Jellyfin instance, it does not change users or libraries and directs the operator to the existing admin page.

The host port binds to a detected RFC1918 LAN IPv4 address; if none is found, it binds to `127.0.0.1`. This avoids publishing the gateway on every host interface by default. The optional Tailscale path installs/authenticates the Linux client and uses Tailscale Serve for tailnet-only HTTPS; it does not use Funnel and does not replace existing Serve rules.

The app signs in with Jellyfin Quick Connect: it displays a one-time code that the user approves in an already signed-in Jellyfin client. No Jellyfin username or password is entered into Cinematic. Quick Connect must be enabled on the Jellyfin server. The server base URL can be changed on the sign-in screen; for a remote server, the browser must be able to reach it and the server must allow the relevant origin. Same-origin use through this gateway is the simplest setup.

## Android Termux validation

- Physically exercised on an Android ARM64 Xiaomi M2101K6I (`sweet`) with Termux and Node.js 24. The checkout was under `/storage/emulated/0/Download/cinematic`; the private-storage build copy and resumed installer stages completed without writing `node_modules` to shared storage.
- The Termux native Jellyfin package installed, but its first startup failed because Jellyfin's apphost did not discover the .NET runtime under Termux's `lib/dotnet`. The service launcher now sets `DOTNET_ROOT` and the architecture-specific variable. A native startup probe then passed and exited without falling back to PRoot.
- On-device HTTP checks returned 200 for Jellyfin `/health`, the Cinematic `/healthz`, `/`, `/tv`, and proxied `/jellyfin/Startup/Configuration`. First-run account setup was reached and is waiting for the operator to enter a username and password. LAN access remains loopback-only until that step completes.
- This validates the native startup and web-serving path only. No physical-device playback, media scan, upload, Tailscale connection, reboot persistence, battery, or thermal test was completed.

## Implemented but not fully validated

- Termux setup requests Android shared storage, verifies it is readable and writable, creates the standard media folders, builds the static frontend and Android ARM64 gateway, and checks native Jellyfin by starting it and probing HTTP health. On x86_64, the Linux/amd64 gateway runs inside Debian PRoot because Go's Android/amd64 target requires CGO. Jellyfin uses a dedicated Debian PRoot container when a native package is unavailable or unhealthy. Managed Jellyfin binds to loopback and disables discovery/UPnP; the gateway becomes LAN-accessible only after initial account setup completes.
- Termux uses TypeScript 6.0.3 with strict type checking, Node.js 24 LTS, and Go 1.24+. Installation is divided into state-stamped stages; `--resume`, `--repair`, `--rebuild-frontend`, `--rebuild-gateway`, and `--doctor` are available. A persistent log is written under `~/.local/share/cinematic/logs/install.log`. Builds are staged in Termux private storage when the checkout is on Android shared storage. If Rolldown's Android native binding cannot be loaded, the installer adds the matching locked-version WASI binding and builds with Rolldown's WASI mode. Lightning CSS is optional here; Vite uses PostCSS. On Android x86_64, Go builds the gateway for Linux/amd64 and runs it inside the owned Debian PRoot because Go's Android/amd64 target requires CGO.
- Termux process supervision uses stale-PID checks, restart backoff, wake locks, log rotation, status/doctor/network/scan/backup commands, and an optional Termux:Boot hook. Jellyfin data, config, and cache bind from Termux private storage even in PRoot; media lives in shared storage. PRoot alias ownership is recorded before creation so interrupted setup can resume without taking over an unrelated distro. Android battery and memory policies can still terminate background services.
- Termux uses the Android Tailscale app on unrooted phones. The installer does not create a system VPN from a daemon inside Termux or PRoot.

## Not implemented or not validated

- Native Linux Jellyfin packages and non-systemd daemon supervision. Docker packages are installed automatically on the supported Linux distributions listed above.
- The Debian PRoot fallback has not completed on a physical Android device. The first attempt stalled during Debian repository setup and was interrupted; native Jellyfin passed health afterward, so PRoot was not needed for this device.
- Windows/WSL2 installer and Windows service integration.
- Tailscale remote access requires a user to approve login and, depending on tailnet settings, enable Serve/HTTPS. The installer does not configure MagicDNS, QR codes, or TV networking beyond Tailscale Serve.
- TV Quick Connect pairing. Remote navigation uses directional-key focus movement, but it has not been tested on physical TV browsers or remotes.
- Upload manager, resumable upload protocol, admin dashboard, user management, native TV app/APK, and native player integration.
- Complete episode progression/countdown, native audio-track selection, quality switching, PiP, playback diagnostics, chapter/intro/credit markers, and concurrent-session conflict handling.
- Advanced filtering, multiple library browsing, recommendations, library artwork cache, full media detail metadata, and backup restoration/rollback automation.
- Hardware acceleration discovery/configuration and playback testing against real codecs/devices.
- Android end-to-end playback tests, screenshots, battery/thermal results, Tailscale remote-access tests, and reboot persistence tests.

## Jellyfin and dependency compatibility

The frontend uses documented REST endpoints rather than generated SDK calls. Jellyfin's TypeScript SDK 0.13 supports server 10.11, while the 1.0 line targets server 12; REST usage avoids coupling this initial client to one generated API schema. The deployment uses the official `jellyfin/jellyfin:latest` container tag so new installs receive the currently published server. Review Jellyfin's upgrade guide and create a backup before major-version upgrades.

TypeScript is pinned at 6.0.3 to avoid TypeScript 7's Android compiler binding requirement. `npm ci --include=optional` and the strict production build pass on Linux x86_64/Node 24. The installer tests Rolldown's actual loadability and has a verified WASI fallback; Lightning CSS is not enabled in the Vite config. The Go gateway passes tests and cross-compiles for Android ARM64 with CGO disabled. The ARM64 gateway and Jellyfin proxy were exercised on the physical Android device. The frontend build reports a large main JavaScript chunk.

## Network and security notes

The gateway does not expose Jellyfin's raw port on the host. `/jellyfin` is proxied internally and `/admin` routes to Jellyfin's native web administration UI. There is no TLS termination in the Compose stack. For access outside a trusted LAN, put the host behind an appropriately configured private VPN or TLS reverse proxy; do not port-forward the gateway or Jellyfin to the public internet by default.

The frontend persists the authenticated Jellyfin user token in local storage and uses it for API and image requests. The gateway translates image/video `api_key` query parameters into an upstream auth header and removes them from the upstream URL. A user token is still a credential: use a trusted device and sign out when finished.

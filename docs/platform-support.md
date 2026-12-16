# Platform support and implementation status

## Current deployable target

The installer currently supports Docker Compose v2 on Linux `x86_64` and `aarch64`. It can install Docker Engine/Compose and basic tools on Ubuntu, Debian, Linux Mint, Raspberry Pi OS 64-bit, Fedora, Arch, and CachyOS, with elevated permission and package installation confirmation. The Jellyfin image and application services persist to `data/jellyfin`, `data/jellyfin/cache`, and `Media/`. Media is mounted read-only into Jellyfin in this release; the in-app resumable upload service is not implemented.

On a fresh Jellyfin container, the installer uses Jellyfin's Startup API to set server defaults, prompt for a primary user, complete first-run configuration, and add the five standard libraries. Password entry is hidden and credentials are not written to disk. On an already configured Jellyfin instance, it does not change users or libraries and directs the operator to the existing admin page.

The host port binds to a detected RFC1918 LAN IPv4 address; if none is found, it binds to `127.0.0.1`. This avoids publishing the gateway on every host interface by default. The optional Tailscale path installs/authenticates the Linux client and uses Tailscale Serve for tailnet-only HTTPS; it does not use Funnel and does not replace existing Serve rules.

The app can also connect to an existing Jellyfin server by entering its base URL at sign-in. For a remote server, the browser must be able to reach it and the server must allow the relevant origin; same-origin use through this gateway is the simplest setup.

## Implemented but not physically validated

- Termux setup requests Android shared storage, verifies it is writable, creates the standard media folders, builds the static frontend and Android ARM64/x86_64 Go gateway, checks a native Jellyfin package by starting it and probing HTTP health, and installs Jellyfin in a dedicated Debian PRoot container when the native path is unavailable or unhealthy. Managed Jellyfin binds to loopback and disables discovery/UPnP; the gateway becomes LAN-accessible only after initial account setup completes.
- Termux process supervision, wake lock, logs, status/doctor/network/scan/backup commands, and an optional Termux:Boot hook are included. Jellyfin config and user data stay in Termux private storage; media lives in shared storage. Android battery and memory policies can still terminate background services.
- Termux uses the Android Tailscale app on unrooted phones. The installer does not create a system VPN from a daemon inside Termux or PRoot.

## Not implemented or not validated

- Native Linux Jellyfin packages and non-systemd daemon supervision. Docker packages are installed automatically on the supported Linux distributions listed above.
- Native Termux and PRoot paths have not been run on a physical Android device. The installer can detect startup failure and choose the PRoot path, but package compatibility, Android storage behavior, battery use, thermal behavior, codec support, and playback remain unverified here.
- Windows/WSL2 installer and Windows service integration.
- Tailscale remote access requires a user to approve login and, depending on tailnet settings, enable Serve/HTTPS. The installer does not configure MagicDNS, QR codes, or TV networking beyond Tailscale Serve.
- TV Quick Connect pairing. Remote navigation uses directional-key focus movement, but it has not been tested on physical TV browsers or remotes.
- Upload manager, resumable upload protocol, admin dashboard, user management, native TV app/APK, and native player integration.
- Complete episode progression/countdown, native audio-track selection, quality switching, PiP, playback diagnostics, chapter/intro/credit markers, and concurrent-session conflict handling.
- Advanced filtering, multiple library browsing, recommendations, library artwork cache, full media detail metadata, and backup restoration/rollback automation.
- Hardware acceleration discovery/configuration and playback testing against real codecs/devices.
- Automated unit, integration, visual, and end-to-end test suites; screenshots and physical-device results.

## Jellyfin and dependency compatibility

The frontend uses documented REST endpoints rather than generated SDK calls. Jellyfin's TypeScript SDK 0.13 supports server 10.11, while the 1.0 line targets server 12; REST usage avoids coupling this initial client to one generated API schema. The deployment uses the official `jellyfin/jellyfin:latest` container tag so new installs receive the currently published server. Review Jellyfin's upgrade guide and create a backup before major-version upgrades.

The current dependency versions were checked against npm listings during implementation; `npm run build` passes, with a warning about the large main JavaScript chunk. Versions and the lockfile should be rechecked before release builds.

## Network and security notes

The gateway does not expose Jellyfin's raw port on the host. `/jellyfin` is proxied internally and `/admin` routes to Jellyfin's native web administration UI. There is no TLS termination in the Compose stack. For access outside a trusted LAN, put the host behind an appropriately configured private VPN or TLS reverse proxy; do not port-forward the gateway or Jellyfin to the public internet by default.

The frontend persists the authenticated Jellyfin user token in local storage and uses it for API and image requests. The gateway translates image/video `api_key` query parameters into an upstream auth header and removes them from the upstream URL. A user token is still a credential: use a trusted device and sign out when finished.

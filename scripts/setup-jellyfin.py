#!/usr/bin/env python3
"""Complete Jellyfin's first-run wizard and add the standard media folders."""
from __future__ import annotations

import getpass
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request


class Jellyfin:
    def __init__(self, base: str):
        self.base = base.rstrip("/")
        self.token = ""

    def request(self, method: str, path: str, payload=None):
        data = None if payload is None else json.dumps(payload).encode()
        headers = {
            "Accept": "application/json",
            "Authorization": 'MediaBrowser Client="Cinematic setup", Device="Installer", DeviceId="cinematic-installer", Version="0.1.0"',
        }
        if data is not None:
            headers["Content-Type"] = "application/json"
        if self.token:
            headers["Authorization"] = f'MediaBrowser Client="Cinematic setup", Device="Installer", DeviceId="cinematic-installer", Version="0.1.0", Token="{self.token}"'
        request = urllib.request.Request(self.base + path, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(request, timeout=8) as response:
                body = response.read()
                if not body:
                    return response.status, None
                text = body.decode("utf-8", "replace")
                try:
                    payload = json.loads(text)
                except json.JSONDecodeError:
                    # Jellyfin's /health endpoint deliberately returns plain
                    # text ("Healthy"), while most setup APIs return JSON.
                    # Keep raw response bodies so health checks don't turn a
                    # successful HTTP 200 into an installer exception.
                    payload = text
                return response.status, payload
        except urllib.error.HTTPError as error:
            detail = error.read().decode("utf-8", "replace")[:240]
            return error.code, detail


def startup_configuration(jf: Jellyfin, attempts: int = 45, delay: float = 2.0):
    """Wait through transient startup 503/404s without masking real setup state."""
    status = 503
    detail = None
    not_found_count = 0
    for _ in range(attempts):
        try:
            status, detail = jf.request("GET", "/Startup/Configuration")
        except (OSError, urllib.error.URLError):
            status = 503
        if status == 404:
            # A freshly starting Jellyfin can briefly return 404 before its
            # Startup API is registered. A configured server keeps returning
            # 404, so a few consecutive responses are enough to classify it.
            not_found_count += 1
            if not_found_count >= 5:
                break
            time.sleep(delay)
            continue
        not_found_count = 0
        if status != 503:
            break
        time.sleep(delay)
    return status, detail


def wait_startup(jf: Jellyfin, attempts: int = 45, delay: float = 2.0):
    # Jellyfin 12 lazily initializes first-user startup state through this
    # endpoint. Read it before deciding that a missing Configuration route
    # means the wizard has already completed.
    try:
        jf.request("GET", "/Startup/User")
    except (OSError, urllib.error.URLError):
        pass
    return startup_configuration(jf, attempts=attempts, delay=delay)


def main() -> int:
    base = sys.argv[1].rstrip("/")
    jf = Jellyfin(base)
    for _ in range(45):
        try:
            status, _ = jf.request("GET", "/health")
            if status == 200:
                break
        except (OSError, urllib.error.URLError):
            pass
        time.sleep(2)
    else:
        print("Jellyfin did not become ready; finish setup later at /admin.", file=sys.stderr)
        return 1

    # Jellyfin may report HTTP 503 for the startup API for a short time after
    # /health first becomes healthy (for example while initializing SQLite).
    # Retry that transient state instead of treating it as a completed setup.
    status, _ = wait_startup(jf)
    if status != 200:
        print("Jellyfin already has a completed or partially completed setup. No account or library settings were changed.")
        app_base = base[:-len('/jellyfin')] if base.endswith('/jellyfin') else base
        print(f"Open {app_base}/admin to review it, or sign in at {app_base}.")
        return 0

    print("Jellyfin first-run setup")
    username = input("Primary account username: ").strip()
    while not username:
        username = input("Enter a username: ").strip()
    while True:
        password = getpass.getpass("Primary account password: ")
        if len(password) < 8:
            print("Use at least 8 characters.")
            continue
        if password != getpass.getpass("Confirm password: "):
            print("Passwords did not match.")
            continue
        break

    # Jellyfin 12 initializes the first-user setup state through this read.
    # Without it, POST /Startup/User may return 404 on a fresh server.
    status, _ = jf.request("GET", "/Startup/User")
    if status != 200:
        print(f"Could not initialize Jellyfin's first-user setup (HTTP {status}). Finish setup at {base}/admin.", file=sys.stderr)
        return 1

    calls = [
        ("/Startup/Configuration", {"ServerName": "Cinematic", "UICulture": "en-US", "MetadataCountryCode": "US", "PreferredMetadataLanguage": "en"}),
        ("/Startup/User", {"Name": username, "Password": password}),
        ("/Startup/RemoteAccess", {"EnableRemoteAccess": True}),
    ]
    for path, payload in calls:
        code, detail = jf.request("POST", path, payload)
        if not 200 <= code < 300:
            print(f"Jellyfin setup stopped at {path} (HTTP {code}). Finish the remaining wizard steps at {base}/admin.", file=sys.stderr)
            if detail:
                print(str(detail)[:240], file=sys.stderr)
            return 1
    code, detail = jf.request("POST", "/Startup/Complete")
    if not 200 <= code < 300:
        print(f"Could not complete the Jellyfin wizard (HTTP {code}). Continue at {base}/admin.", file=sys.stderr)
        return 1

    code, auth = jf.request("POST", "/Users/AuthenticateByName", {"Username": username, "Pw": password})
    password = ""
    if code != 200 or not isinstance(auth, dict) or not auth.get("AccessToken"):
        print("Jellyfin setup completed, but automatic library creation could not authenticate. Add libraries at /admin.", file=sys.stderr)
        return 0
    jf.token = auth["AccessToken"]

    code, folders = jf.request("GET", "/Library/VirtualFolders")
    existing = {folder.get("Name", "").casefold() for folder in folders} if code == 200 and isinstance(folders, list) else set()
    media_root = os.environ.get("CINEMATIC_MEDIA_ROOT", "/media")
    libraries = [
        ("Movies", "movies", os.path.join(media_root, "Movies")),
        ("TV Shows", "tvshows", os.path.join(media_root, "TV Shows")),
        ("Documentaries", "movies", os.path.join(media_root, "Documentaries")),
        ("Anime", "mixed", os.path.join(media_root, "Anime")),
        ("Home Videos", "homevideos", os.path.join(media_root, "Home Videos")),
        ("Incoming", "mixed", os.path.join(media_root, "Incoming")),
    ]
    for name, kind, media_path in libraries:
        if name.casefold() in existing:
            continue
        query = urllib.parse.urlencode({"name": name, "collectionType": kind, "paths": media_path, "refreshLibrary": "false"})
        code, detail = jf.request("POST", "/Library/VirtualFolders?" + query, {"Name": name, "CollectionType": kind, "RefreshLibrary": False})
        if not 200 <= code < 300:
            print(f"Could not add the {name} library (HTTP {code}); add /media path {media_path} in Jellyfin Dashboard > Libraries.", file=sys.stderr)
            if detail:
                print(str(detail)[:240], file=sys.stderr)
    jf.request("POST", "/Library/Refresh")
    print("Jellyfin setup complete. The admin password is not stored by Cinematic.")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (KeyboardInterrupt, EOFError):
        print("\nSetup interrupted. Continue in the Jellyfin wizard at /admin.", file=sys.stderr)
        raise SystemExit(130)

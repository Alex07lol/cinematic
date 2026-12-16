#!/usr/bin/env python3
"""Ask Jellyfin to scan its configured libraries."""
import getpass
import sys
import urllib.error
import urllib.request

base = sys.argv[1].rstrip("/")
token = getpass.getpass("Jellyfin administrator user token (input hidden): ")
request = urllib.request.Request(base + "/Library/Refresh", headers={"X-Emby-Token": token}, method="POST")
try:
    with urllib.request.urlopen(request, timeout=15):
        pass
except urllib.error.HTTPError as error:
    print(f"Jellyfin rejected the refresh request (HTTP {error.code}).", file=sys.stderr)
    raise SystemExit(1)
except OSError as error:
    print(f"Could not reach Jellyfin: {error}", file=sys.stderr)
    raise SystemExit(1)
print("Jellyfin library refresh requested.")

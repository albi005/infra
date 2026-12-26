#!/usr/bin/env nix-shell
#!nix-shell -p python3 -i python3

import os
import sys

if len(sys.argv) != 2:
    print(f"Usage: {sys.argv[0]} <ENV_VAR_NAME>", file=sys.stderr)
    sys.exit(1)

KEY = sys.argv[1]
raw = os.environ.get(KEY)
if raw is None:
    print(f"{KEY} is not set", file=sys.stderr)
    sys.exit(1)

for path in raw.split(":"):
    if not path:
        continue
    try:
        if os.listdir(path):
            print(path)
    except OSError:
        pass

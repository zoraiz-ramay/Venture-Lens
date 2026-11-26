#!/usr/bin/env python3
"""Issue, list and revoke partner API keys against the local runs.db.

For development. In a deployment use the admin API (/api/admin/partner-keys) inside the running
app, so the change reaches the S3 copy the container owns.

Usage:
    py -3 scripts/partner_keys.py create "Acme Research" --daily-limit 100
    py -3 scripts/partner_keys.py list
    py -3 scripts/partner_keys.py revoke 3
"""
from __future__ import annotations

import argparse
import json
import os
import sys

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))
# A local runs.db must never be uploaded over the deployment's copy.
os.environ["S3_SYNC"] = "0"

from api import store  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="cmd", required=True)
    create = sub.add_parser("create")
    create.add_argument("name")
    create.add_argument("--daily-limit", type=int, default=100)
    sub.add_parser("list")
    revoke = sub.add_parser("revoke")
    revoke.add_argument("id", type=int)
    args = parser.parse_args()

    if args.cmd == "create":
        raw, row = store.create_partner_key(args.name, "cli", args.daily_limit)
        print(json.dumps(row, indent=2))
        print(f"\nAPI key (shown once, store it now):\n{raw}")
    elif args.cmd == "list":
        print(json.dumps(store.list_partner_keys(), indent=2))
    elif not store.revoke_partner_key(args.id):
        print(f"No active key with id {args.id}.", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())

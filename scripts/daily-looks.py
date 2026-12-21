#!/usr/bin/env python3
"""Prepare, review and publish the daily editorial looks from a weekly lot sheet.

Usage:
  python3 scripts/daily-looks.py validate <fiche.json>
  python3 scripts/daily-looks.py quote <fiche.json>
  python3 scripts/daily-looks.py generate <fiche.json> --date AAAA-MM-JJ --confirmed-cost X
  python3 scripts/daily-looks.py generate <fiche.json> --lot --confirmed-cost X
  python3 scripts/daily-looks.py review
  python3 scripts/daily-looks.py publish --date AAAA-MM-JJ | --id ID
  python3 scripts/daily-looks.py discard --date AAAA-MM-JJ [--replace] | --id ID [--replacement-id ID]

Ids are always read from the server (`list_looks`), never from the local index. With several
drafts for a date, pass --id (publish, discard) or --replacement-id (discard --replace).

Environment (never a command-line argument, never printed, never written to a file):
  DAILY_LOOK_ADMIN_URL     URL of the daily-look-admin function (https://, or http://localhost for tests)
  DAILY_LOOK_ADMIN_SECRET  its dedicated secret

`generate` is the only paid command: it refuses to start unless the lot is valid and
--confirmed-cost equals the quoted maximum to the cent. The format is in
docs/marketing/daily-looks/README.md.
"""

import argparse
import sys
from pathlib import Path

import daily_looks_lib as lib

ROOT = Path(__file__).resolve().parent.parent
BUILD_DIR = ROOT / ".build"
INDEX_PATH = BUILD_DIR / "daily-looks-index.json"
REVIEW_PATH = BUILD_DIR / "daily-looks-review.html"


def build_parser():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="command", required=True)
    for name in ("validate", "quote"):
        sub.add_parser(name).add_argument("sheet")
    g = sub.add_parser("generate")
    g.add_argument("sheet")
    g.add_argument("--date")
    g.add_argument("--lot", action="store_true")
    g.add_argument("--confirmed-cost", type=float, dest="confirmed_cost")
    sub.add_parser("review")
    pub = sub.add_parser("publish")
    pub.add_argument("--date")
    pub.add_argument("--id", dest="look_id")
    dis = sub.add_parser("discard")
    dis.add_argument("--date")
    dis.add_argument("--id", dest="look_id")
    dis.add_argument("--replace", action="store_true")
    dis.add_argument("--replacement-id", dest="replacement_id")
    return p


def make_client():
    creds = lib.read_credentials()
    if creds is None:
        print("DAILY_LOOK_ADMIN_URL et DAILY_LOOK_ADMIN_SECRET doivent être définis dans l'environnement.",
              file=sys.stderr)
        sys.exit(2)
    try:
        return lib.AdminClient(*creds)
    except ValueError as exc:
        print(exc, file=sys.stderr)
        sys.exit(2)


def load_sheet(path):
    try:
        return lib.load_lot(path)
    except (OSError, ValueError) as exc:
        print(f"Fiche illisible ({exc.__class__.__name__}) : {path}", file=sys.stderr)
        sys.exit(2)


def cmd_validate(args):
    errors = lib.validate_lot(load_sheet(args.sheet))
    if errors:
        print("Fiche invalide :")
        for e in errors:
            print(f"  - {e}")
        return 1
    print("Fiche valide.")
    return 0


def cmd_review(client):
    try:
        drafts = client.call({"action": "list_drafts"}).get("drafts", [])
    except lib.AdminError as exc:
        print(f"Lecture des brouillons refusée ({exc.code}) : {exc.message}", file=sys.stderr)
        return 1
    BUILD_DIR.mkdir(parents=True, exist_ok=True)
    REVIEW_PATH.write_text(lib.render_review_html(drafts), encoding="utf-8")
    print(f"{len(drafts)} brouillon(s). Page de relecture : {REVIEW_PATH}")
    return 0


def fetch_looks(client, date):
    """Drafts and published rows from the server, for one date when given."""
    payload = {"action": "list_looks"}
    if date:
        payload["look_date"] = date
    return client.call(payload).get("looks", [])


def cmd_publish(client, date, look_id):
    if not date and not look_id:
        print("Indiquez --date AAAA-MM-JJ ou --id.", file=sys.stderr)
        return 2
    try:
        ids = lib.resolve_publish([] if look_id else fetch_looks(client, date), date, look_id)
        res = client.call({"action": "publish", "id": ids["id"]})
    except lib.ResolveError as exc:
        print(exc, file=sys.stderr)
        return 1
    except lib.AdminError as exc:
        print(f"Publication refusée ({exc.code}) : {exc.message}", file=sys.stderr)
        return 1
    published_date = res.get("look_date") or date
    if published_date:
        lib.record_index(INDEX_PATH, published_date, res.get("id", ids["id"]))
    print(f"Look {published_date or ids['id']} publié.")
    return 0


def cmd_discard(client, date, look_id, replace, replacement_id):
    if not date and not look_id:
        print("Indiquez --date AAAA-MM-JJ ou --id.", file=sys.stderr)
        return 2
    if look_id and (replace or replacement_id) and not replacement_id and not date:
        print("Avec --id et --replace, indiquez --date ou --replacement-id.", file=sys.stderr)
        return 2
    try:
        need_list = date and not (look_id and (not replace or replacement_id))
        looks = fetch_looks(client, date) if need_list else []
        ids = lib.resolve_discard(looks, date, replace=replace, explicit_id=look_id,
                                  replacement_id=replacement_id)
        client.call({"action": "discard", **ids})
    except lib.ResolveError as exc:
        print(exc, file=sys.stderr)
        return 1
    except lib.AdminError as exc:
        print(f"Retrait refusé ({exc.code}) : {exc.message}", file=sys.stderr)
        return 1
    print(("Look remplacé" if "replacement_id" in ids else "Look retiré") + f" (id {ids['id']}).")
    return 0


def main(argv=None):
    args = build_parser().parse_args(argv)
    if args.command == "validate":
        return cmd_validate(args)
    if args.command in ("generate", "quote"):
        # Read and validate the lot (and the arguments) first: refusals need no credentials and
        # no network. The client is a factory, so credentials are read only after those checks.
        lot = load_sheet(args.sheet)
        if args.command == "quote":
            return lib.run_quote(make_client, lot)
        return lib.run_generate(make_client, lot, date=args.date, lot_mode=args.lot,
                                confirmed_cost=args.confirmed_cost, index_path=INDEX_PATH)
    client = make_client()
    if args.command == "review":
        return cmd_review(client)
    if args.command == "publish":
        return cmd_publish(client, args.date, args.look_id)
    return cmd_discard(client, args.date, args.look_id, args.replace, args.replacement_id)


if __name__ == "__main__":
    sys.exit(main())

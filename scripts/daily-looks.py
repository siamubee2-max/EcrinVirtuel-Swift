#!/usr/bin/env python3
"""Prepare, review and publish the daily editorial looks from a weekly lot sheet.

Usage:
  python3 scripts/daily-looks.py validate <fiche.json>
  python3 scripts/daily-looks.py quote <fiche.json>
  python3 scripts/daily-looks.py generate <fiche.json> --date AAAA-MM-JJ --confirmed-cost X
  python3 scripts/daily-looks.py generate <fiche.json> --lot --confirmed-cost X
  python3 scripts/daily-looks.py review
  python3 scripts/daily-looks.py publish --date AAAA-MM-JJ
  python3 scripts/daily-looks.py discard --date AAAA-MM-JJ [--replace-with-date AAAA-MM-JJ]

Environment (never a command-line argument, never printed, never written to a file):
  DAILY_LOOK_ADMIN_URL     URL of the daily-look-admin function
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
    pub.add_argument("--date", required=True)
    dis = sub.add_parser("discard")
    dis.add_argument("--date", required=True)
    dis.add_argument("--replace-with-date", dest="replace_with_date")
    return p


def make_client():
    creds = lib.read_credentials()
    if creds is None:
        print("DAILY_LOOK_ADMIN_URL et DAILY_LOOK_ADMIN_SECRET doivent être définis dans l'environnement.",
              file=sys.stderr)
        sys.exit(2)
    return lib.AdminClient(*creds)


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


def cmd_publish(client, date):
    try:
        drafts = client.call({"action": "list_drafts"}).get("drafts", [])
        match = next((d for d in drafts if d.get("look_date") == date), None)
        if match is None:
            print(f"Aucun brouillon daté du {date}.", file=sys.stderr)
            return 1
        res = client.call({"action": "publish", "id": match["id"]})
    except lib.AdminError as exc:
        print(f"Publication refusée ({exc.code}) : {exc.message}", file=sys.stderr)
        return 1
    lib.record_index(INDEX_PATH, res.get("look_date", date), res.get("id", match["id"]))
    print(f"Look du {date} publié.")
    return 0


def cmd_discard(client, date, replace_date):
    index = lib.load_index(INDEX_PATH)
    look_id = index.get(date)
    if not look_id:
        print(f"Id inconnu pour le {date} : l'index local ({INDEX_PATH}) ne le contient pas. "
              "Rien n'a été retiré.", file=sys.stderr)
        return 1
    payload = {"action": "discard", "id": look_id}
    if replace_date:
        replacement = index.get(replace_date)
        if not replacement:
            print(f"Id inconnu pour le remplacement du {replace_date}. Rien n'a été retiré.", file=sys.stderr)
            return 1
        payload["replacement_id"] = replacement
    try:
        client.call(payload)
    except lib.AdminError as exc:
        print(f"Retrait refusé ({exc.code}) : {exc.message}", file=sys.stderr)
        return 1
    print(f"Look du {date} retiré.")
    return 0


def main(argv=None):
    args = build_parser().parse_args(argv)
    if args.command == "validate":
        return cmd_validate(args)
    if args.command == "generate":
        # Validate and check arguments before asking for credentials: refusals need no network.
        lot = load_sheet(args.sheet)
        return lib.run_generate(make_client(), lot, date=args.date, lot_mode=args.lot,
                                confirmed_cost=args.confirmed_cost, index_path=INDEX_PATH)
    client = make_client()
    if args.command == "quote":
        return lib.run_quote(client, load_sheet(args.sheet))
    if args.command == "review":
        return cmd_review(client)
    if args.command == "publish":
        return cmd_publish(client, args.date)
    return cmd_discard(client, args.date, args.replace_with_date)


if __name__ == "__main__":
    sys.exit(main())

"""Tests for scripts/daily_looks_lib.py. Standard library only, no network."""

import copy
import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import daily_looks_lib as lib  # noqa: E402

LANGS = ("fr", "en", "de", "es", "it", "pt")


def loc(text):
    return {lang: f"{text} {lang}" for lang in LANGS}


def real_item():
    return {
        "kind": "jewelry", "catalog_id": "jw-1", "name": loc("Collier"),
        "maker": "Atelier Test", "description": None,
        "reference_url": "https://example.com/collier.jpg",
    }


def imagined_item():
    return {
        "kind": "clothing", "catalog_id": None, "name": loc("Robe"),
        "maker": None, "description": "A long linen dress", "reference_url": None,
    }


def make_lot():
    return {
        "week": "2026-S53",
        "cast": {
            "f1": {"gender": "f", "description": "A woman in her thirties"},
            "m1": {"gender": "m", "body_part_id": "3f2b8c1e-5a4d-4e7b-9c1a-0d2e6f8a7b90", "image_url": "https://example.com/m.jpg"},
        },
        "looks": [
            {"look_date": "2026-12-28", "model": "f1", "title": loc("Lundi"),
             "style_note": "soft light", "items": [real_item(), imagined_item()]},
            {"look_date": "2026-12-29", "model": "m1", "title": loc("Mardi"),
             "style_note": None, "items": [imagined_item()]},
        ],
    }


def quote(min_usd=0.15, max_usd=0.30):
    return {"calls": {"min": 1, "max": 2}, "unit_cost_usd": 0.15,
            "estimate_usd": {"min": min_usd, "max": max_usd}, "model": "fake"}


class FakeClient:
    """Records every request; never touches the network."""

    def __init__(self, quotes=None, fail_generate_on=None):
        self.requests = []
        self.quotes = quotes or {}
        self.fail_generate_on = fail_generate_on

    def call(self, payload):
        self.requests.append(copy.deepcopy(payload))
        action = payload["action"]
        if action == "quote":
            return self.quotes.get(payload["spec"]["look_date"], quote())
        if action == "generate":
            if payload["spec"]["look_date"] == self.fail_generate_on:
                raise lib.AdminError("boom", "provider_failed", 502)
            d = payload["spec"]["look_date"]
            return {"id": f"id-{d}", "look_date": d, "draft_url": "https://signed.example/secret-token"}
        raise AssertionError(f"unexpected action {action}")

    def actions(self, name):
        return [r for r in self.requests if r["action"] == name]


class ValidateTests(unittest.TestCase):
    def test_valid_lot_has_no_errors(self):
        self.assertEqual(lib.validate_lot(make_lot()), [])

    def test_non_uuid_body_part_id_is_reported(self):
        lot = make_lot()
        lot["cast"]["m1"]["body_part_id"] = "bp-1"
        errors = lib.validate_lot(lot)
        self.assertTrue(
            any("2026-12-29" in e and "model.body_part_id: must be a UUID" in e for e in errors), errors)

    def test_duplicate_date_is_reported(self):
        lot = make_lot()
        lot["looks"][1]["look_date"] = "2026-12-28"
        errors = lib.validate_lot(lot)
        self.assertTrue(any("2026-12-28" in e and "duplicate" in e for e in errors), errors)

    def test_missing_language_is_reported_with_look_date(self):
        lot = make_lot()
        del lot["looks"][0]["title"]["it"]
        errors = lib.validate_lot(lot)
        self.assertTrue(any("2026-12-28" in e and "title.it" in e for e in errors), errors)

    def test_unknown_cast_key_is_reported(self):
        lot = make_lot()
        lot["looks"][0]["model"] = "ghost"
        errors = lib.validate_lot(lot)
        self.assertTrue(any("2026-12-28" in e and "ghost" in e for e in errors), errors)

    def test_imagined_item_with_maker_is_reported(self):
        lot = make_lot()
        item = lot["looks"][0]["items"][1]
        item["maker"] = "Atelier Test"  # catalog_id still null: a real piece now needs an https reference
        errors = lib.validate_lot(lot)
        self.assertTrue(any("items[1].reference_url" in e for e in errors), errors)

    def test_imagined_item_with_reference_is_reported(self):
        lot = make_lot()
        lot["looks"][0]["items"][1]["reference_url"] = "https://example.com/x.jpg"
        errors = lib.validate_lot(lot)
        self.assertTrue(any("items[1].reference_url" in e and "imagined" in e for e in errors), errors)

    def test_same_gender_on_consecutive_dates_is_reported(self):
        lot = make_lot()
        lot["looks"][1]["model"] = "f1"
        errors = lib.validate_lot(lot)
        self.assertTrue(any("2026-12-29" in e and "gender" in e for e in errors), errors)

    def test_same_gender_with_a_gap_is_allowed(self):
        lot = make_lot()
        lot["looks"][1]["model"] = "f1"
        lot["looks"][1]["look_date"] = "2026-12-30"
        self.assertEqual(lib.validate_lot(lot), [])

    def test_to_specs_maps_cast_to_model(self):
        specs = lib.to_specs(make_lot())
        self.assertEqual(specs[0]["model"], {"description": "A woman in her thirties"})
        self.assertEqual(specs[1]["model"], {"body_part_id": "3f2b8c1e-5a4d-4e7b-9c1a-0d2e6f8a7b90", "image_url": "https://example.com/m.jpg"})
        self.assertEqual([s["look_date"] for s in specs], ["2026-12-28", "2026-12-29"])


class MoneyTests(unittest.TestCase):
    def test_total_estimate_sums_min_and_max(self):
        total = lib.total_estimate([quote(0.15, 0.30), quote(0.10, 0.20)])
        self.assertEqual(round(total[0] * 100), 25)
        self.assertEqual(round(total[1] * 100), 50)

    def test_costs_match_exact_cent_only(self):
        self.assertTrue(lib.costs_match(0.30, 0.30))
        self.assertTrue(lib.costs_match(0.1 + 0.2, 0.30))  # float noise must not matter
        self.assertFalse(lib.costs_match(0.30, 0.31))
        self.assertFalse(lib.costs_match(0.50, 0.30))


class GenerateTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.index = Path(self.tmp.name) / "index.json"
        self.out = []

    def run_gen(self, client, lot, **kw):
        kw.setdefault("index_path", self.index)
        return lib.run_generate(client, lot, emit=self.out.append, **kw)

    def test_generate_without_confirmed_cost_calls_nothing(self):
        client = FakeClient()
        code = self.run_gen(client, make_lot(), date="2026-12-28", lot_mode=False, confirmed_cost=None)
        self.assertNotEqual(code, 0)
        self.assertEqual(client.requests, [])

    def test_generate_with_wrong_cost_calls_nothing(self):
        client = FakeClient()
        code = self.run_gen(client, make_lot(), date="2026-12-28", lot_mode=False, confirmed_cost=0.31)
        self.assertNotEqual(code, 0)
        self.assertEqual(client.actions("generate"), [])

    def test_generate_with_invalid_lot_calls_nothing(self):
        lot = make_lot()
        del lot["looks"][0]["title"]["it"]
        client = FakeClient()
        code = self.run_gen(client, lot, date="2026-12-28", lot_mode=False, confirmed_cost=0.30)
        self.assertNotEqual(code, 0)
        self.assertEqual(client.requests, [])

    def test_generate_single_sends_confirmed_cost_and_records_index(self):
        client = FakeClient()
        code = self.run_gen(client, make_lot(), date="2026-12-28", lot_mode=False, confirmed_cost=0.30)
        self.assertEqual(code, 0)
        gen = client.actions("generate")
        self.assertEqual(len(gen), 1)
        self.assertEqual(gen[0]["confirmed_cost_usd"], 0.30)
        self.assertEqual(json.loads(self.index.read_text()), {"2026-12-28": "id-2026-12-28"})
        self.assertNotIn("signed.example", "\n".join(self.out))

    def test_lot_mode_requires_sum_of_maxima_and_sends_each_own_max(self):
        client = FakeClient(quotes={"2026-12-28": quote(0.15, 0.30), "2026-12-29": quote(0.10, 0.20)})
        self.assertNotEqual(self.run_gen(client, make_lot(), date=None, lot_mode=True, confirmed_cost=0.30), 0)
        self.assertEqual(client.actions("generate"), [])
        code = self.run_gen(client, make_lot(), date=None, lot_mode=True, confirmed_cost=0.50)
        self.assertEqual(code, 0)
        self.assertEqual([g["confirmed_cost_usd"] for g in client.actions("generate")], [0.30, 0.20])

    def test_lot_mode_stops_at_first_failure_and_reports_billing(self):
        client = FakeClient(fail_generate_on="2026-12-28")
        code = self.run_gen(client, make_lot(), date=None, lot_mode=True, confirmed_cost=0.60)
        self.assertNotEqual(code, 0)
        self.assertEqual(len(client.actions("generate")), 1)
        self.assertTrue(any("facturé" in line for line in self.out), self.out)


class ReviewTests(unittest.TestCase):
    def test_review_html_lists_each_item_and_marks_imagined(self):
        drafts = [{
            "id": "d1", "look_date": "2026-12-28", "title": loc("Lundi"),
            "draft_url": "https://signed.example/img.jpg",
            "items": [real_item(), imagined_item()],
        }]
        html = lib.render_review_html(drafts)
        self.assertIn("Collier fr", html)
        self.assertIn("Atelier Test", html)
        self.assertIn("Robe fr", html)
        self.assertIn("imaginé", html)
        self.assertEqual(html.count("imaginé"), 1)
        self.assertIn("https://signed.example/img.jpg", html)

    def test_review_html_escapes_markup(self):
        item = imagined_item()
        item["name"]["fr"] = "<script>x</script>"
        html = lib.render_review_html([{"id": "d", "look_date": "2026-12-28", "title": loc("T"),
                                        "draft_url": "https://a.example/x", "items": [item]}])
        self.assertNotIn("<script>x", html)


if __name__ == "__main__":
    unittest.main()

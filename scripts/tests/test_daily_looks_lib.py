"""Tests for scripts/daily_looks_lib.py. Standard library only, no network."""

import copy
import io
import json
import sys
import tempfile
import unittest
import urllib.error
from pathlib import Path
from unittest import mock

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

    def __init__(self, quotes=None, fail_generate_on=None, generate_error=None, generate_result=None):
        self.requests = []
        self.quotes = quotes or {}
        self.fail_generate_on = fail_generate_on
        self.generate_error = generate_error  # AdminError raised on the failing date
        self.generate_result = generate_result  # replaces the success body (callable(date) -> value)

    def call(self, payload):
        self.requests.append(copy.deepcopy(payload))
        action = payload["action"]
        if action == "quote":
            return self.quotes.get(payload["spec"]["look_date"], quote())
        if action == "generate":
            d = payload["spec"]["look_date"]
            if d == self.fail_generate_on:
                raise self.generate_error or lib.AdminError("boom", "provider_failed", 502)
            if self.generate_result is not None:
                return self.generate_result(d)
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

    def fail_first(self, error):
        client = FakeClient(fail_generate_on="2026-12-28", generate_error=error)
        code = self.run_gen(client, make_lot(), date=None, lot_mode=True, confirmed_cost=0.60)
        self.assertEqual(code, 1)
        self.assertEqual(len(client.actions("generate")), 1)
        return "\n".join(self.out)

    def test_failure_with_billed_false_says_not_billed(self):
        text = self.fail_first(lib.AdminError("fal down", "generation_failed", 502, billed=False))
        self.assertIn("non facturé", text)
        self.assertNotIn("facturation inconnue", text)
        self.assertIn("Échec sans facturation : 2026-12-28", text)
        self.assertIn("Non lancés : 2026-12-29", text)

    def test_failure_with_billed_true_says_billed(self):
        text = self.fail_first(lib.AdminError("db down", "database_error", 500, billed=True))
        self.assertIn("(facturé)", text)
        self.assertIn("Facturé : 2026-12-28", text)

    def test_timeout_is_billing_unknown(self):
        text = self.fail_first(lib.AdminError("appel impossible (TimeoutError)", "network"))
        self.assertIn("facturation inconnue pour 2026-12-28", text)
        self.assertIn("Facturation inconnue (à vérifier chez le fournisseur) : 2026-12-28", text)
        self.assertIn("Facturé : rien", text)

    def test_gateway_504_html_is_billing_unknown(self):
        text = self.fail_first(lib.AdminError("HTTP 504", "http_error", 504))
        self.assertIn("facturation inconnue pour 2026-12-28", text)

    def test_ok_response_with_null_draft_url_is_a_billed_success(self):
        client = FakeClient(generate_result=lambda d: {"id": f"id-{d}", "look_date": d, "draft_url": None})
        code = self.run_gen(client, make_lot(), date="2026-12-28", lot_mode=False, confirmed_cost=0.30)
        self.assertEqual(code, 0)
        self.assertEqual(json.loads(self.index.read_text()), {"2026-12-28": "id-2026-12-28"})
        text = "\n".join(self.out)
        self.assertIn("Facturé : 2026-12-28", text)
        self.assertIn("review", text)

    def test_malformed_success_keeps_the_summary(self):
        results = {"2026-12-28": {"draft_url": "https://signed.example/x"}, "2026-12-29": []}
        client = FakeClient(generate_result=lambda d: results[d])
        code = self.run_gen(client, make_lot(), date=None, lot_mode=True, confirmed_cost=0.60)
        self.assertEqual(code, 0)
        self.assertEqual(len(client.actions("generate")), 2)
        self.assertIn("Facturé : 2026-12-28, 2026-12-29", "\n".join(self.out))
        self.assertFalse(self.index.exists())

    def test_client_factory_is_called_only_after_local_checks(self):
        calls = []

        def factory():
            calls.append(1)
            return FakeClient()

        self.run_gen(factory, make_lot(), date="2026-12-28", lot_mode=False, confirmed_cost=None)
        lot = make_lot()
        del lot["looks"][0]["title"]["it"]
        self.run_gen(factory, lot, date="2026-12-28", lot_mode=False, confirmed_cost=0.30)
        self.assertEqual(calls, [])
        self.run_gen(factory, make_lot(), date="2026-12-28", lot_mode=False, confirmed_cost=0.30)
        self.assertEqual(calls, [1])


class ClientTests(unittest.TestCase):
    def http_error(self, status, body):
        return urllib.error.HTTPError("https://x.example", status, "err", {}, io.BytesIO(body))

    def call_with(self, error):
        client = lib.AdminClient("https://x.example/fn", "s3cret")
        with mock.patch("urllib.request.urlopen", side_effect=error):
            with self.assertRaises(lib.AdminError) as ctx:
                client.call({"action": "generate"})
        return ctx.exception

    def test_json_error_body_carries_explicit_billed(self):
        body = json.dumps({"error": "x", "code": "generation_failed", "billed": False}).encode()
        exc = self.call_with(self.http_error(502, body))
        self.assertIs(exc.billed, False)
        self.assertEqual(exc.code, "generation_failed")

    def test_html_gateway_body_is_billing_unknown(self):
        exc = self.call_with(self.http_error(504, b"<html>Gateway Timeout</html>"))
        self.assertIsNone(exc.billed)
        self.assertEqual(exc.status, 504)

    def test_timeout_is_billing_unknown(self):
        exc = self.call_with(TimeoutError())
        self.assertIsNone(exc.billed)
        self.assertEqual(exc.code, "network")

    def test_non_boolean_billed_is_unknown(self):
        body = json.dumps({"error": "x", "code": "c", "billed": "no"}).encode()
        self.assertIsNone(self.call_with(self.http_error(500, body)).billed)


class AdminUrlTests(unittest.TestCase):
    def test_https_and_local_http_are_accepted(self):
        for url in ("https://x.supabase.co/functions/v1/f", "http://localhost:54321/functions/v1/f",
                    "http://127.0.0.1:54321/f", "http://localhost"):
            self.assertIsNone(lib.admin_url_problem(url), url)
            lib.AdminClient(url, "s")

    def test_other_urls_are_refused_before_any_request(self):
        for url in ("http://x.supabase.co/f", "http://localhost.evil.example/f", "ftp://x.example/f",
                    "x.supabase.co/f", "", "http://127.0.0.1.evil.example/f"):
            self.assertIsNotNone(lib.admin_url_problem(url), url)
            with mock.patch("urllib.request.urlopen") as urlopen:
                with self.assertRaises(ValueError):
                    lib.AdminClient(url, "s")
                urlopen.assert_not_called()


def row(look_id, date, status, created="2026-12-21T10:00:00Z"):
    return {"id": look_id, "look_date": date, "status": status, "title": loc("T"),
            "created_at": created, "published_at": None}


class ResolveIdsTests(unittest.TestCase):
    D = "2026-12-28"

    def test_publish_one_draft(self):
        looks = [row("d1", self.D, "draft"), row("p9", "2026-12-29", "draft")]
        self.assertEqual(lib.resolve_publish(looks, self.D), {"id": "d1"})

    def test_publish_several_drafts_asks_for_id_and_lists_them(self):
        looks = [row("d1", self.D, "draft", "2026-12-21T10:00:00Z"), row("d2", self.D, "draft", "2026-12-21T11:00:00Z")]
        with self.assertRaises(lib.ResolveError) as ctx:
            lib.resolve_publish(looks, self.D)
        self.assertIn("--id", str(ctx.exception))
        self.assertIn("d1", str(ctx.exception))
        self.assertIn("2026-12-21T11:00:00Z", str(ctx.exception))

    def test_publish_nothing_for_the_date(self):
        with self.assertRaises(lib.ResolveError):
            lib.resolve_publish([row("p", self.D, "published")], self.D)

    def test_publish_explicit_id_wins(self):
        looks = [row("d1", self.D, "draft"), row("d2", self.D, "draft")]
        self.assertEqual(lib.resolve_publish(looks, self.D, "d2"), {"id": "d2"})

    def test_plain_discard_targets_the_published_look_not_the_fresh_draft(self):
        looks = [row("pub", self.D, "published"), row("new", self.D, "draft")]
        self.assertEqual(lib.resolve_discard(looks, self.D), {"id": "pub"})

    def test_plain_discard_of_a_single_draft(self):
        self.assertEqual(lib.resolve_discard([row("d1", self.D, "draft")], self.D), {"id": "d1"})

    def test_plain_discard_with_several_drafts_asks_for_id(self):
        looks = [row("d1", self.D, "draft"), row("d2", self.D, "draft")]
        with self.assertRaises(lib.ResolveError) as ctx:
            lib.resolve_discard(looks, self.D)
        self.assertIn("--id", str(ctx.exception))

    def test_replace_published_by_the_single_draft(self):
        looks = [row("pub", self.D, "published"), row("new", self.D, "draft")]
        self.assertEqual(lib.resolve_discard(looks, self.D, replace=True),
                         {"id": "pub", "replacement_id": "new"})

    def test_replace_with_several_drafts_asks_for_replacement_id(self):
        looks = [row("pub", self.D, "published"), row("a", self.D, "draft"), row("b", self.D, "draft")]
        with self.assertRaises(lib.ResolveError) as ctx:
            lib.resolve_discard(looks, self.D, replace=True)
        self.assertIn("--replacement-id", str(ctx.exception))
        self.assertEqual(lib.resolve_discard(looks, self.D, replace=True, replacement_id="b"),
                         {"id": "pub", "replacement_id": "b"})

    def test_replace_published_without_draft_is_refused(self):
        with self.assertRaises(lib.ResolveError):
            lib.resolve_discard([row("pub", self.D, "published")], self.D, replace=True)

    def test_replace_without_published_look_is_refused(self):
        with self.assertRaises(lib.ResolveError):
            lib.resolve_discard([row("d1", self.D, "draft")], self.D, replace=True)

    def test_nothing_for_the_date(self):
        with self.assertRaises(lib.ResolveError):
            lib.resolve_discard([row("x", "2026-12-29", "draft")], self.D)

    def test_explicit_ids_are_used_as_given(self):
        self.assertEqual(lib.resolve_discard([], None, explicit_id="a"), {"id": "a"})
        self.assertEqual(lib.resolve_discard([], None, explicit_id="a", replacement_id="b"),
                         {"id": "a", "replacement_id": "b"})
        looks = [row("pub", self.D, "published"), row("new", self.D, "draft")]
        self.assertEqual(lib.resolve_discard(looks, self.D, explicit_id="new"), {"id": "new"})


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

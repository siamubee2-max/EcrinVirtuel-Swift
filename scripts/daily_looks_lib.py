"""Pure helpers for scripts/daily-looks.py (daily editorial looks).

Standard library only. The validation mirrors `validateLookSpec` in
supabase/functions/daily-look-admin/look.ts, with the same dotted error paths,
each message prefixed with the look's date. All HTTP goes through one injectable
client object (`AdminClient` here, a fake in the tests).
"""

import datetime
import html
import json
import math
import os
import re
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

LANGS = ("fr", "en", "de", "es", "it", "pt")
KINDS = ("clothing", "jewelry", "accessory")
_UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.IGNORECASE)
MAX_ITEMS = 8
DATE_RE = re.compile(r"^(\d{4})-(\d{2})-(\d{2})$")
GENERATE_TIMEOUT_S = 240
DEFAULT_TIMEOUT_S = 60


class AdminError(Exception):
    """An error answered by the admin function, or a transport failure."""

    def __init__(self, message, code="unknown", status=0, billed=None):
        super().__init__(message)
        self.message = message
        self.code = code
        self.status = status
        # True / False only when the server said so explicitly; None means "unknown"
        # (network error, timeout, gateway page without JSON).
        self.billed = billed


# ---------------------------------------------------------------------------
# HTTP client (the only place that touches the network)
# ---------------------------------------------------------------------------

class AdminClient:
    """POSTs `{action, ...}` to the admin function. The secret never leaves this object."""

    def __init__(self, url, secret):
        problem = admin_url_problem(url)
        if problem:
            raise ValueError(problem)
        self._url = url
        self._secret = secret

    def call(self, payload):
        body = json.dumps(payload).encode("utf-8")
        req = urllib.request.Request(
            self._url, data=body, method="POST",
            headers={"content-type": "application/json", "x-admin-secret": self._secret},
        )
        timeout = GENERATE_TIMEOUT_S if payload.get("action") == "generate" else DEFAULT_TIMEOUT_S
        try:
            with urllib.request.urlopen(req, timeout=timeout) as res:
                return json.loads(res.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            message, code, billed = f"HTTP {exc.code}", "http_error", None
            try:
                data = json.loads(exc.read().decode("utf-8"))
                message = str(data.get("error", message))
                code = str(data.get("code", code))
                if isinstance(data.get("billed"), bool):
                    billed = data["billed"]
            except (ValueError, UnicodeDecodeError, AttributeError):
                pass
            raise AdminError(message, code, exc.code, billed) from None
        except (urllib.error.URLError, TimeoutError, ValueError) as exc:
            raise AdminError(f"appel impossible ({exc.__class__.__name__})", "network") from None


def admin_url_problem(url):
    """None when the URL may carry the secret: https, or http only for a local test server."""
    try:
        parsed = urllib.parse.urlsplit(url)
        host = parsed.hostname
    except ValueError:
        return "DAILY_LOOK_ADMIN_URL n'est pas une URL valide."
    if parsed.scheme == "https" and host:
        return None
    if parsed.scheme == "http" and host in ("localhost", "127.0.0.1"):
        return None
    return ("DAILY_LOOK_ADMIN_URL doit commencer par https:// "
            "(http:// n'est accepté que pour localhost ou 127.0.0.1). Aucune requête envoyée.")


def read_credentials(environ=None):
    """Returns (url, secret) from the environment only, or None if either is missing."""
    env = os.environ if environ is None else environ
    url, secret = env.get("DAILY_LOOK_ADMIN_URL", ""), env.get("DAILY_LOOK_ADMIN_SECRET", "")
    return (url, secret) if url and secret else None


# ---------------------------------------------------------------------------
# Lot sheet: loading and validation
# ---------------------------------------------------------------------------

def load_lot(path):
    with open(path, encoding="utf-8") as fh:
        return json.load(fh)


def _is_str(v):
    return isinstance(v, str) and v.strip() != ""


def _parse_date(s):
    if not isinstance(s, str) or not DATE_RE.match(s):
        return None
    try:
        return datetime.date.fromisoformat(s)
    except ValueError:
        return None


def _check_localized(value, path, errors):
    if not isinstance(value, dict):
        errors.extend(f"{path}.{lang}: missing" for lang in LANGS)
        return
    for lang in LANGS:
        if not _is_str(value.get(lang)):
            errors.append(f"{path}.{lang}: missing or empty")


def _optional_str(raw, key):
    """Returns (value, ok): absent or null is None, a string is itself, anything else is not ok."""
    v = raw.get(key)
    if v is None:
        return None, True
    return (v, True) if isinstance(v, str) else (None, False)


def _check_item(raw, i, errors):
    p = f"items[{i}]"
    if not isinstance(raw, dict):
        errors.append(f"{p}: must be an object")
        return
    if raw.get("kind") not in KINDS:
        errors.append(f"{p}.kind: must be clothing, jewelry or accessory")
    _check_localized(raw.get("name"), f"{p}.name", errors)

    fields = {}
    for key in ("catalog_id", "maker", "description", "reference_url"):
        value, ok = _optional_str(raw, key)
        if not ok:
            errors.append(f"{p}.{key}: must be a string or null")
        fields[key] = (value, ok)
    maker, maker_ok = fields["maker"]
    if maker_ok and maker is not None and maker.strip() == "":
        errors.append(f"{p}.maker: must not be empty")

    catalog_id, cat_ok = fields["catalog_id"]
    description, desc_ok = fields["description"]
    reference, ref_ok = fields["reference_url"]
    if not (cat_ok and maker_ok):
        return
    if catalog_id is None and maker is None:
        if desc_ok and not (description and description.strip()):
            errors.append(f"{p}.description: required for an imagined piece")
        if reference:
            errors.append(f"{p}.reference_url: not allowed on an imagined piece")
    elif ref_ok and not (reference and reference.startswith("https://")):
        errors.append(f"{p}.reference_url: an https:// URL is required for a real piece")


def _check_model(raw, errors):
    if not isinstance(raw, dict):
        errors.append("model: must be an object")
        return
    if "body_part_id" in raw or "image_url" in raw:
        body_part = raw.get("body_part_id")
        if not _is_str(body_part):
            errors.append("model.body_part_id: missing or empty")
        elif not _UUID_RE.match(body_part):
            errors.append("model.body_part_id: must be a UUID")
        image = raw.get("image_url")
        if not _is_str(image) or not image.startswith("https://"):
            errors.append("model.image_url: an https:// URL is required")
    elif not _is_str(raw.get("description")):
        errors.append("model.description: missing or empty")


def validate_spec(spec):
    """Mirror of `validateLookSpec`: returns a list of 'path: message' strings."""
    errors = []
    if not isinstance(spec, dict):
        return ["spec: must be an object"]
    if _parse_date(spec.get("look_date")) is None:
        errors.append("look_date: must be a real date formatted YYYY-MM-DD")
    _check_localized(spec.get("title"), "title", errors)
    _check_model(spec.get("model"), errors)
    items = spec.get("items")
    if not isinstance(items, list) or not 1 <= len(items) <= MAX_ITEMS:
        errors.append(f"items: must contain 1 to {MAX_ITEMS} pieces")
    if isinstance(items, list):
        for i, item in enumerate(items):
            _check_item(item, i, errors)
    note = spec.get("style_note")
    if note is not None and not isinstance(note, str):
        errors.append("style_note: must be a string or null")
    return errors


def _cast_model(entry):
    """The `model` part of a spec, from a cast entry (the gender is not sent)."""
    if "body_part_id" in entry or "image_url" in entry:
        return {"body_part_id": entry.get("body_part_id"), "image_url": entry.get("image_url")}
    return {"description": entry.get("description")}


def _look_label(look, index):
    date = look.get("look_date") if isinstance(look, dict) else None
    return date if isinstance(date, str) and date else f"looks[{index}]"


def validate_lot(lot):
    """Returns every problem of the lot sheet; an empty list means it can be quoted."""
    if not isinstance(lot, dict):
        return ["lot: must be an object"]
    errors = []
    cast = lot.get("cast")
    looks = lot.get("looks")
    if not isinstance(cast, dict) or not cast:
        errors.append("cast: must be a non-empty object")
        cast = {}
    if not isinstance(looks, list) or not looks:
        errors.append("looks: must be a non-empty list")
        return errors

    for key, entry in cast.items():
        if not isinstance(entry, dict) or entry.get("gender") not in ("f", "m"):
            errors.append(f"cast.{key}.gender: must be 'f' or 'm'")

    seen = {}
    dated = []  # (date, gender, label)
    for i, look in enumerate(looks):
        label = _look_label(look, i)
        if not isinstance(look, dict):
            errors.append(f"{label}: must be an object")
            continue
        date = look.get("look_date")
        if isinstance(date, str):
            if date in seen:
                errors.append(f"{label}: duplicate date in the lot (looks[{seen[date]}] and looks[{i}])")
            else:
                seen[date] = i

        key = look.get("model")
        entry = cast.get(key) if isinstance(key, str) else None
        if not isinstance(entry, dict):
            errors.append(f"{label}: model: unknown cast key {key!r}")
            spec_errors = validate_spec({**look, "model": {"description": "-"}})
        else:
            spec_errors = validate_spec({**look, "model": _cast_model(entry)})
            parsed = _parse_date(date)
            if parsed is not None and entry.get("gender") in ("f", "m"):
                dated.append((parsed, entry["gender"], label))
        errors.extend(f"{label}: {e}" for e in spec_errors)

    dated.sort(key=lambda t: t[0])
    for (d1, g1, _), (d2, g2, label2) in zip(dated, dated[1:]):
        if (d2 - d1).days == 1 and g1 == g2:
            errors.append(f"{label2}: gender: same gender ({g2}) as the previous day; alternate women and men")
    return errors


def to_specs(lot):
    """One spec per look (the body of the `quote` / `generate` requests), sorted by date."""
    cast = lot["cast"]
    specs = []
    for look in lot["looks"]:
        specs.append({
            "look_date": look["look_date"],
            "title": look["title"],
            "model": _cast_model(cast[look["model"]]),
            "items": [
                {**item, "catalog_id": item.get("catalog_id"), "maker": item.get("maker"),
                 "description": item.get("description"), "reference_url": item.get("reference_url")}
                for item in look["items"]
            ],
            "style_note": look.get("style_note"),
        })
    return sorted(specs, key=lambda s: s["look_date"])


# ---------------------------------------------------------------------------
# Money: integer cents, never float equality
# ---------------------------------------------------------------------------

def cents(amount):
    return round(amount * 100)


def total_estimate(quotes):
    """Sums `estimate_usd.min` and `.max` over the quotes; returns (min, max) in dollars."""
    lo = sum(cents(q["estimate_usd"]["min"]) for q in quotes)
    hi = sum(cents(q["estimate_usd"]["max"]) for q in quotes)
    return lo / 100, hi / 100


def costs_match(confirmed, estimate_max):
    """True only when both amounts are the same to the cent."""
    if not all(isinstance(x, (int, float)) and math.isfinite(x) for x in (confirmed, estimate_max)):
        return False
    return cents(confirmed) == cents(estimate_max)


# ---------------------------------------------------------------------------
# Local index {look_date: id}: a convenience log only. It never decides which id is sent.
# ---------------------------------------------------------------------------

def load_index(path):
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def record_index(path, look_date, look_id):
    path = Path(path)
    index = {**load_index(path), look_date: look_id}
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(index, indent=2, sort_keys=True), encoding="utf-8")
    tmp.replace(path)


# ---------------------------------------------------------------------------
# Id resolution: ids come from the server's `list_looks`, never from the local index
# ---------------------------------------------------------------------------

class ResolveError(Exception):
    """The ids cannot be decided without the user's input; the message says what to pass."""


def _rows(looks, date, status):
    return [r for r in looks if r.get("look_date") == date and r.get("status") == status]


def _describe(rows):
    return "\n".join(f"  - {r.get('id')} (créé le {r.get('created_at')})" for r in rows)


def resolve_publish(looks, date, explicit_id=None):
    """Id of the draft to publish: `--id`, else the only draft of the date."""
    if explicit_id:
        return {"id": explicit_id}
    drafts = _rows(looks, date, "draft")
    if not drafts:
        raise ResolveError(f"Aucun brouillon daté du {date}.")
    if len(drafts) > 1:
        raise ResolveError(f"{len(drafts)} brouillons datés du {date} : précisez --id.\n{_describe(drafts)}")
    return {"id": drafts[0]["id"]}


def resolve_discard(looks, date, *, replace=False, explicit_id=None, replacement_id=None):
    """Ids for `discard`: the target (`--id`, else the published look of the date, else the only
    draft), and with `replace` the replacement (`--replacement-id`, else the only other draft)."""
    replace = replace or bool(replacement_id)
    published = _rows(looks, date, "published")
    drafts = _rows(looks, date, "draft")

    if explicit_id:
        target = explicit_id
    elif published:
        if len(published) > 1:
            raise ResolveError(f"{len(published)} looks publiés datés du {date} : précisez --id.\n{_describe(published)}")
        target = published[0]["id"]
    elif replace:
        raise ResolveError(f"Aucun look publié daté du {date} à remplacer.")
    elif len(drafts) == 1:
        target = drafts[0]["id"]
    elif drafts:
        raise ResolveError(f"{len(drafts)} brouillons datés du {date} : précisez --id.\n{_describe(drafts)}")
    else:
        raise ResolveError(f"Aucun look daté du {date}.")

    if not replace:
        return {"id": target}
    if replacement_id:
        return {"id": target, "replacement_id": replacement_id}
    candidates = [d for d in drafts if d["id"] != target]
    if not candidates:
        raise ResolveError(f"Aucun brouillon daté du {date} pour remplacer le look publié. Rien n'a été retiré.")
    if len(candidates) > 1:
        raise ResolveError(f"{len(candidates)} brouillons datés du {date} : précisez --replacement-id.\n"
                           f"{_describe(candidates)}")
    return {"id": target, "replacement_id": candidates[0]["id"]}


# ---------------------------------------------------------------------------
# Commands (testable: client and output are injected)
# ---------------------------------------------------------------------------

def _usd(x):
    return f"{x:.2f} $"


def _client(client):
    """`client` may be a factory: credentials are then read only after the local checks pass."""
    return client if hasattr(client, "call") else client()


def run_quote(client, lot, emit=print):
    errors = validate_lot(lot)
    if errors:
        emit("Fiche invalide, aucun appel envoyé :")
        for e in errors:
            emit(f"  - {e}")
        return 1
    client = _client(client)
    specs = to_specs(lot)
    quotes = []
    for spec in specs:
        try:
            q = client.call({"action": "quote", "spec": spec})
        except AdminError as exc:
            emit(f"{spec['look_date']} : devis refusé ({exc.code}) : {exc.message}")
            return 1
        quotes.append(q)
        c, e = q["calls"], q["estimate_usd"]
        emit(f"{spec['look_date']} : {c['min']} à {c['max']} appel(s), {_usd(e['min'])} à {_usd(e['max'])}")
    lo, hi = total_estimate(quotes)
    emit(f"Total : {_usd(lo)} à {_usd(hi)}")
    emit(f"Pour générer toute la fiche : --lot --confirmed-cost {hi:.2f}")
    return 0


def run_generate(client, lot, *, date, lot_mode, confirmed_cost, index_path, emit=print):
    """Quotes, compares to the confirmed cost, then generates. Nothing is generated unless
    the lot is valid and the confirmed cost equals the quoted maximum to the cent."""
    if confirmed_cost is None:
        emit("Coût confirmé manquant : relancez avec --confirmed-cost <montant du devis>. Rien n'a été appelé.")
        return 2
    if bool(lot_mode) == bool(date):
        emit("Indiquez soit --date AAAA-MM-JJ, soit --lot. Rien n'a été appelé.")
        return 2
    errors = validate_lot(lot)
    if errors:
        emit("Fiche invalide, rien n'a été appelé :")
        for e in errors:
            emit(f"  - {e}")
        return 1
    specs = to_specs(lot)
    if not lot_mode:
        specs = [s for s in specs if s["look_date"] == date]
        if not specs:
            emit(f"Aucun look daté du {date} dans la fiche. Rien n'a été appelé.")
            return 1

    client = _client(client)
    quotes = []
    for spec in specs:
        try:
            quotes.append(client.call({"action": "quote", "spec": spec}))
        except AdminError as exc:
            emit(f"{spec['look_date']} : devis refusé ({exc.code}) : {exc.message}. Rien n'a été généré.")
            return 1
    _, total_max = total_estimate(quotes)
    if not costs_match(confirmed_cost, total_max):
        emit(f"Le coût confirmé ({_usd(confirmed_cost)}) ne correspond pas au devis maximal "
             f"({_usd(total_max)}). Rien n'a été généré.")
        return 1

    billed, unknown, unbilled = [], [], []
    for n, (spec, q) in enumerate(zip(specs, quotes)):
        date = spec["look_date"]
        try:
            res = client.call({"action": "generate", "spec": spec,
                               "confirmed_cost_usd": q["estimate_usd"]["max"]})
        except AdminError as exc:
            if exc.billed is True:
                billed.append(date)
                state = "facturé"
            elif exc.billed is False:
                unbilled.append(date)
                state = "non facturé"
            else:
                unknown.append(date)
                state = f"facturation inconnue pour {date}"
            emit(f"{date} : échec ({exc.code}) : {exc.message} ({state})")
            _emit_summary(emit, billed, unknown, unbilled, [s["look_date"] for s in specs[n + 1:]])
            return 1
        # A 200 means the draft is saved and billed. A malformed body must not lose the summary.
        res = res if isinstance(res, dict) else {}
        billed.append(date)
        look_id = res.get("id")
        if isinstance(look_id, str) and look_id:
            record_index(index_path, res.get("look_date") or date, look_id)
            emit(f"{date} : brouillon créé (id {look_id})")
        else:
            emit(f"{date} : réponse incomplète (id absent), brouillon probablement créé et facturé : "
                 "vérifiez avec « review ».")
        if "draft_url" in res and not res["draft_url"]:
            emit(f"{date} : URL de relecture indisponible, relancez « review ».")
    emit(f"Terminé. Facturé : {', '.join(billed)}. Lancez « review » pour relire.")
    return 0


def _emit_summary(emit, billed, unknown, unbilled, not_started):
    emit("Arrêt au premier échec.")
    emit("  Facturé : " + (", ".join(billed) or "rien"))
    emit("  Facturation inconnue (à vérifier chez le fournisseur) : " + (", ".join(unknown) or "aucun"))
    emit("  Échec sans facturation : " + (", ".join(unbilled) or "aucun"))
    emit("  Non lancés : " + (", ".join(not_started) or "aucun"))


# ---------------------------------------------------------------------------
# Review page
# ---------------------------------------------------------------------------

def _esc(value):
    return html.escape("" if value is None else str(value), quote=True)


def _item_html(item):
    name = _esc((item.get("name") or {}).get("fr"))
    if item.get("catalog_id") is None and item.get("maker") is None:
        return f"<li>{_esc(item.get('kind'))} : {name} <em>(imaginé)</em></li>"
    maker = f" - {_esc(item['maker'])}" if item.get("maker") else ""
    ref = f' <a href="{_esc(item["reference_url"])}">référence</a>' if item.get("reference_url") else ""
    return f"<li>{_esc(item.get('kind'))} : {name}{maker}{ref}</li>"


def render_review_html(drafts):
    """Local review page. Signed `draft_url` values go here and nowhere else."""
    cards = []
    for d in drafts:
        title = _esc((d.get("title") or {}).get("fr"))
        items = "\n".join(_item_html(i) for i in d.get("items", []))
        cards.append(
            f'<section><h2>{_esc(d.get("look_date"))} - {title}</h2>'
            f'<img src="{_esc(d.get("draft_url"))}" alt="{title}">'
            f'<ul>\n{items}\n</ul><p>id : {_esc(d.get("id"))}</p></section>'
        )
    body = "\n".join(cards) if cards else "<p>Aucun brouillon.</p>"
    return (
        '<!doctype html><html lang="fr"><head><meta charset="utf-8">'
        "<title>Looks du jour - relecture</title>"
        "<style>body{font-family:sans-serif;max-width:900px;margin:2rem auto}"
        "section{display:inline-block;vertical-align:top;width:280px;margin:1rem}"
        "img{width:100%;aspect-ratio:9/16;object-fit:cover}</style></head><body>"
        f"<h1>Looks du jour - relecture</h1>{body}</body></html>"
    )

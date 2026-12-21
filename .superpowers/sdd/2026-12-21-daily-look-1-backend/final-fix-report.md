# Final fix report: daily editorial look backend

Base 4c05b93. Nothing deployed, no SQL applied, no network call, nothing paid.

## Items

### I1 Two models, two prices
- look.ts: `ModelConfig`, `parsePrice` (~l.282), `pickModel` (~l.293): text model + `DAILY_LOOK_UNIT_COST_USD` without reference image, edit model + `DAILY_LOOK_UNIT_COST_EDIT_USD` otherwise. Missing piece returns `{ok:false, missing:<secret>}`.
- index.ts: `readConfig` (l.72) replaces `readPricing`; `quoteFor` (l.97) uses the price of the picked model and returns 503 `not_configured` naming the secret. `handleGenerate` quotes before any provider call; the cost row uses the same price.
- look.ts `costRecord(stage, unit, success, model)` (l.267): `provider` is now the model name actually used (was "fal").
- `DEFAULT_MODEL_EDIT` removed: `DAILY_LOOK_MODEL_EDIT` is now required for a look with reference images (the brief asks for 503 when the edit model is not configured).
- scripts/deploy-daily-look.sh and README: secrets list updated.
- Tests: pickModel (text, edit, missing edit price/model, missing text price/model), parsePrice, costRecord with model.

### I2 Discard/swap resolve ids from the server
- index.ts `handleListLooks` (l.276) + `list_looks` route (l.479): admin-only, optional `look_date` (YYYY-MM-DD else 400), returns `{looks:[{id, look_date, status, title, created_at, published_at}]}` for draft and published rows, no signed URLs. `list_drafts` unchanged.
- daily_looks_lib.py: `ResolveError`, `resolve_publish` (l.354), `resolve_discard` (l.366). Rules: publish = `--id`, else the only draft, else list + ask `--id`. Discard = `--id`, else the published look of the date, else the only draft, else list + ask `--id`; `--replace` = published look replaced by the only other draft (several: `--replacement-id`); `--replacement-id` implies replace; replace without a published look or without a draft is refused with nothing sent.
- daily-looks.py: `publish --date|--id`, `discard --date|--id [--replace] [--replacement-id]`; `--replace-with-date` removed; `fetch_looks` calls `list_looks`. The local index is still written after generate/publish but is never read to pick an id.
- Tests (ResolveIdsTests, 13): one draft, several drafts, published + one draft with replace, published + no draft with replace, nothing for the date, explicit ids, plain discard prefers the published look over the fresh draft.
- README commands updated.

### I3 Billing truth after a failed generate
- index.ts: `withBilled` (l.65). Every error of `generate` carries `billed`: false for config/spec/cost refusals and for failures before fal accepts; true as soon as fal accepted (`state.stage !== "none"`), including storage/database failures after completion. Signed-URL failure after the draft is saved and cost recorded now returns 200 `{id, look_date, draft_url:null}` (l.248).
- daily_looks_lib.py: `AdminError.billed` (True/False only when the server said so as a JSON boolean; else None for network error, timeout, non-JSON gateway body). `run_generate` prints "(facturé)", "(non facturé)" or "facturation inconnue pour <date>", and the summary lists Facturé / Facturation inconnue / Échec sans facturation / Non lancés separately (`_emit_summary`, l.510). A malformed 200 (non-dict, missing id or look_date) counts as billed, keeps the summary, skips the index write when id is missing; null `draft_url` prints a "relancez review" note.
- Tests: billed false, billed true, timeout, 504 HTML body (fake client, plus real `AdminClient.call` parsing with a mocked urlopen), 200 with draft_url null, malformed success.

### Minors
- M1 index.ts l.311: publish copies to `<look_date>/<uuid>.jpg` in `daily-looks` and stores that key. Discard/restore already used the stored `image_path`. Added: after a successful swap the replaced look's now-orphaned public file is removed (l.424), otherwise a demoted look's image would stay publicly served at its old key.
- M2 look.ts l.28, l.225: discard window is today-1 .. today+8 (`TIMEZONE_MARGIN_DAYS`), comment and refusal reason updated; test rewritten (yesterday, J+7, J+8 refused; J+9 and two days ago allowed).
- M3 fal-queue.ts l.62: one retry (after the poll interval) on a 5xx status poll.
- M4 fal-queue.ts `isFalHost` (l.96, https only, host equal to or ending with `.fal.media`, `.fal.run`, `.fal.ai`); `downloadFalImage` retries with the key only for such hosts. Test file `supabase/functions/daily-look-admin/fal-queue_test.ts` (placed there so the required `deno test` run covers it).
- M5 daily_looks_lib.py `admin_url_problem` (l.81), enforced in `AdminClient.__init__` (ValueError, no request) and surfaced by `make_client` (exit 2). https, or http only for localhost / 127.0.0.1. Tests: accepted and refused URLs, urlopen never called.
- M6 README: after a stopped `--lot`, continue look by look with `--date`; `"maker": "<créateur>"` placeholder; note that a real maker name needs the maker's consent.
- M7 daily-looks.py `main`: the lot is loaded first for generate/quote, and `run_generate`/`run_quote` now receive the client factory (`make_client`) and call it only after all local checks (arguments, lot validation, date selection). Docstring comment is therefore true. Test: factory not called on missing cost or invalid lot.

## Checks
$ deno check supabase/functions/daily-look-admin/index.ts

$ deno test supabase/functions/daily-look-admin/
running 2 tests from ./supabase/functions/daily-look-admin/fal-queue_test.ts
isFalHost: fal hosts and their subdomains over https ... ok (1ms)
isFalHost: look-alike, foreign, non-https and invalid URLs never get the key ... ok (834µs)
running 24 tests from ./supabase/functions/daily-look-admin/look_test.ts
valid fully imagined spec passes ... ok (2ms)
missing language in title is reported ... ok (412µs)
imagined item with maker is rejected ... ok (124µs)
imagined item with reference_url is rejected ... ok (91µs)
real item without https reference_url is rejected ... ok (224µs)
all errors are returned together ... ok (9ms)
impossible date 2026-02-30 is rejected ... ok (201µs)
buildPrompt orders model then real items ... ok (286µs)
buildPrompt for imagined look has no image ... ok (109µs)
buildPrompt never contains a maker name ... ok (76µs)
callCount imagined → 1..1 ; 3 real items → 1..3 ... ok (144µs)
canDiscard draft → ok ... ok (96µs)
canDiscard published today → refused ... ok (97µs)
canDiscard window is today-1 .. today+8 (device timezones): edges refused, outside ok ... ok (101µs)
canDiscard published today with same-title replacement → ok ... ok (84µs)
canDiscard with different-title replacement → refused ... ok (61µs)
secretsMatch: equal → true ; different length / null / empty expected → false ... ok (197µs)
validateLookSpec rejects a non-UUID model.body_part_id before any spend ... ok (286µs)
costRecord: an accepted job is billed even when a later step fails ... ok (120µs)
pickModel: text model and text price without reference image ... ok (93µs)
pickModel: edit model and edit price with reference images ... ok (51µs)
pickModel: a missing edit price or model names the secret; text-only is unaffected ... ok (86µs)
pickModel: a missing text price or model names the secret; edit-only is unaffected ... ok (69µs)
parsePrice: positive finite numbers only ... ok (88µs)

ok | 26 passed | 0 failed (94ms)


$ python3 -m unittest discover -s scripts/tests -p 'test_daily_looks_lib.py'
.............................................
----------------------------------------------------------------------
Ran 45 tests in 0.019s

OK

$ bash -n scripts/deploy-daily-look.sh
exit 0

## HTTP contract changes
- New action `list_looks` (`look_date` optional) -> `{looks:[{id, look_date, status, title, created_at, published_at}]}`.
- `generate`: every error body now has `billed: boolean`; signed-URL failure is now 200 with `draft_url: null` instead of 500 `storage_error`.
- `quote`/`generate` 503 `not_configured` can now name `DAILY_LOOK_UNIT_COST_EDIT_USD` and `DAILY_LOOK_MODEL_EDIT` (no default edit model any more).
- Published image keys are `<look_date>/<uuid>.jpg` (was `<look_date>.jpg`). Cost rows' `provider` is the model name.
- New secret to create before deploy: `DAILY_LOOK_UNIT_COST_EDIT_USD` (and `DAILY_LOOK_MODEL_EDIT`).

## Not fixed / notes
- The 401 and pre-parse errors of `generate` carry no `billed` field (the request was never processed; the script treats a missing field as "unknown" per the brief).
- fal status/response/cancel URLs from the submit response still receive the key (only the result download was in scope).
- No handler-level test for index.ts (needs Deno.serve/Supabase mocks); the pure rules are covered in look.ts tests.

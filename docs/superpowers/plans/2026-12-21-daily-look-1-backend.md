# Look du jour éditorial, livraison 1 : données, fonction serveur, script — plan d'implémentation

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Pouvoir préparer, relire et publier un look du jour depuis le poste de l'utilisateur, sans toucher à l'app iOS.

**Architecture:** Une migration crée les tables, le stockage et le compteur. Une fonction Supabase `daily-look-admin`, protégée par un secret dédié, génère, publie et retire les looks ; sa logique (validation, consigne, règles) vit dans un module pur testé avec Deno. Un script Python local lit une fiche de lot, chiffre, appelle la fonction et fabrique la page de relecture. Les clés des fournisseurs ne quittent jamais Supabase.

**Tech Stack:** PostgreSQL (Supabase), Deno/TypeScript (Edge Function), Python 3 standard library (`unittest`, `urllib`), fal.ai (file d'attente).

**Spec:** `docs/superpowers/specs/2026-12-21-daily-editorial-look-design.md`

Ce plan couvre l'étape 1 de l'« ordre de livraison » de la note. Les étapes 2 (bloc dans l'app) et 3 (notifications nommées, mesure côté app) auront chacune leur plan, une fois un premier look publié.

## Global Constraints

- Projet Supabase : `vffafgzlsmfecqejoytw`. Migration numérotée `022`.
- **Aucune génération payante sans devis annoncé et « oui » explicite de l'utilisateur.** Un seul essai avant un lot, jamais de variantes en parallèle, pas de relance sans accord.
- **Aucune action sur la production sans accord explicite** : appliquer la migration, déployer la fonction, créer un secret sont des étapes où l'on s'arrête et où l'on demande.
- Les clés (`FAL_API_KEY`, etc.) ne se lisent, ne s'impriment, ne se commitent jamais. `DAILY_LOOK_ADMIN_SECRET` est créé et saisi **par l'utilisateur** (tableau de bord Supabase → Functions → Secrets, et variable d'environnement locale) ; l'agent ne le génère pas dans un fichier suivi et ne l'affiche pas.
- **`supabase/functions/tryon-generate/` n'est pas modifié par ce plan.** La note demandait d'en extraire l'appel fournisseur ; ce plan crée le module partagé et ne l'utilise que dans la nouvelle fonction. Brancher `tryon-generate` dessus est un changement du chemin de production le plus fragile de l'app et fera l'objet d'une décision séparée.
- Image en 9:16, JPEG.
- Six langues obligatoires dans chaque titre et nom de pièce : `fr`, `en`, `de`, `es`, `it`, `pt`.
- Une pièce imaginée (`catalog_id` nul et `maker` nul) n'a ni marque, ni créateur, ni prix. Aucune marque du catalogue de vêtements n'est nommée.
- Code et commentaires en anglais. Pas de journalisation de secrets ni d'URL signées.

## Review Focus

1. Un appel sans le secret, ou avec un mauvais secret : refus 401, sans indiquer si le secret existe ; comparaison à temps constant. → test Tâche 2 (règle) et vérification Tâche 3.
2. Un look publié deux fois pour la même date : la seconde publication est refusée proprement, pas d'erreur 500. → vérification Tâche 1 (index unique) et Tâche 3.
3. Retirer un look publié daté d'aujourd'hui à J+7 : refusé, sauf remplacement gardant le même titre. → test Tâche 2.
4. Une fiche de lot avec une langue manquante, une date en double, ou une pièce imaginée portant un créateur : rejetée avant tout appel payant, avec la ligne fautive. → tests Tâche 2 et Tâche 4.
5. `generate --lot` lancé sans `--confirmed-cost`, ou avec un montant différent du devis : rien n'est appelé. → test Tâche 4.

---

### Task 1: Migration `022_daily_looks.sql`

**Files:**
- Create: `supabase/migrations/022_daily_looks.sql`
- Create: `supabase/tests/022_daily_looks_checks.sql` (requêtes de vérification dans une transaction annulée)

**Interfaces:**
- Produces:
  - `public.daily_looks(id uuid pk default gen_random_uuid(), look_date date not null, status text not null check (status in ('draft','published')), title jsonb not null, image_path text not null, model_ref uuid null, items jsonb not null default '[]', created_at timestamptz not null default now(), published_at timestamptz null)`
  - index unique partiel sur `(look_date) where status = 'published'`
  - RLS activée ; une seule politique : `select` pour `anon` et `authenticated` avec `status = 'published'`. Aucune politique d'écriture (rôle de service uniquement).
  - `public.daily_look_stats(look_date date pk, views bigint not null default 0, try_taps bigint not null default 0, notification_opens bigint not null default 0)` ; RLS activée, aucune politique.
  - `public.log_daily_look_event(p_look_date date, p_kind text) returns void`, `security definer`, `search_path = public`, exécutable par `anon` et `authenticated` ; `p_kind` ∈ `view`, `try_tap`, `notification_open`, sinon exception ; `p_look_date` hors de `current_date - 1 … current_date + 1` → ne fait rien ; incrémente par `insert … on conflict (look_date) do update`.
  - buckets : `daily-looks` (public), `daily-looks-drafts` (privé), créés par `insert into storage.buckets … on conflict do nothing`.

- [ ] **Step 1: Write `supabase/tests/022_daily_looks_checks.sql`**

Un bloc `begin; … rollback;` qui insère (rôle de service) un brouillon et un look publié pour deux dates, passe en `set local role anon`, puis vérifie par `do $$ … assert … $$` : anon voit 1 ligne ; `insert` anon échoue ; un second `published` pour la même date lève `unique_violation` ; `log_daily_look_event(current_date,'view')` deux fois donne `views = 2` ; `log_daily_look_event(current_date,'bogus')` lève une exception ; une date à J+5 ne crée aucune ligne ; `select` anon sur `daily_look_stats` renvoie 0 ligne.

- [ ] **Step 2: Write the migration** avec les objets listés ci-dessus, idempotente (`if not exists`, `create or replace`).

- [ ] **Step 3: STOP — demander l'accord pour appliquer la migration en production.** Dire ce qu'elle crée (2 tables, 1 fonction, 2 buckets, rien de modifié ni supprimé).

- [ ] **Step 4: Apply and verify** (après accord) : appliquer via le connecteur Supabase (`apply_migration`) ou `supabase db push`, puis exécuter le fichier de vérifications.
Expected: aucune assertion en échec ; `select count(*) from public.daily_looks` = 0 après le `rollback`.

- [ ] **Step 5: Commit**

```bash
git add supabase/migrations/022_daily_looks.sql supabase/tests/022_daily_looks_checks.sql
git commit -m "feat(db): daily_looks tables, stats counter and storage buckets"
```

---

### Task 2: Logique pure de `daily-look-admin`

**Files:**
- Create: `supabase/functions/daily-look-admin/look.ts`
- Test: `supabase/functions/daily-look-admin/look_test.ts`

**Interfaces:**
- Produces:

```ts
export const LANGS = ["fr", "en", "de", "es", "it", "pt"] as const
export type Localized = Record<(typeof LANGS)[number], string>
export type LookItem = {
  kind: "clothing" | "jewelry" | "accessory"
  catalog_id: string | null
  name: Localized
  maker: string | null
  description: string | null      // required when imagined
  reference_url: string | null    // required when catalog_id or maker is set
}
export type LookModel = { body_part_id: string; image_url: string } | { description: string }
export type LookSpec = {
  look_date: string               // YYYY-MM-DD
  title: Localized
  model: LookModel
  items: LookItem[]               // 1…8
  style_note: string | null
}
export function isImagined(item: LookItem): boolean            // catalog_id === null && maker === null
export function validateLookSpec(input: unknown): { ok: true; spec: LookSpec } | { ok: false; errors: string[] }
export function buildPrompt(spec: LookSpec): { prompt: string; imageUrls: string[] }
export function callCount(spec: LookSpec): { min: number; max: number }
export function canDiscard(look: { status: "draft" | "published"; look_date: string }, today: string, replacement: { title: Localized } | null, currentTitle: Localized): { ok: true } | { ok: false; reason: string }
export function secretsMatch(given: string | null, expected: string): boolean   // constant-time
```

Règles fixées :
- `validateLookSpec` : date au format `YYYY-MM-DD` et réelle ; les six langues présentes et non vides dans `title` et dans chaque `name` ; 1 à 8 pièces ; une pièce imaginée exige `description` et interdit `reference_url` ; une pièce réelle exige `reference_url` en `https://` ; `maker` non vide implique pièce réelle ; toutes les erreurs sont renvoyées, pas seulement la première.
- `buildPrompt` : `imageUrls` = image du mannequin s'il existe, puis `reference_url` des pièces réelles dans l'ordre ; la consigne décrit un mannequin en pied, habillé de la tête aux pieds, cadrage 9:16, fond éditorial sobre, et désigne chaque image de référence par son rang (« image 2 : … ») en exigeant de la reproduire fidèlement sans rien ajouter ; les pièces imaginées et le mannequin inventé sont décrits par leur texte ; aucun nom de marque dans la consigne.
- `callCount` : `min` = 1 ; `max` = 1 si aucune pièce réelle, sinon nombre de pièces réelles (repli « une pièce par appel »).
- `canDiscard` : un brouillon se retire toujours ; un look publié dont la date est strictement passée ou au-delà de J+7 aussi ; entre aujourd'hui et J+7 inclus, refus sauf `replacement` dont le titre est identique dans les six langues.

- [ ] **Step 1: Write the failing tests**

```ts
Deno.test("valid fully imagined spec passes", …)                 // ok === true
Deno.test("missing language in title is reported", …)            // errors contient "title.de"
Deno.test("imagined item with maker is rejected", …)             // Review Focus 4
Deno.test("imagined item with reference_url is rejected", …)
Deno.test("real item without https reference_url is rejected", …)
Deno.test("all errors are returned together", …)                 // 3 fautes → errors.length === 3
Deno.test("impossible date 2026-02-30 is rejected", …)
Deno.test("buildPrompt orders model then real items", …)         // imageUrls === [model, refA, refB]
Deno.test("buildPrompt for imagined look has no image", …)       // imageUrls.length === 0
Deno.test("buildPrompt never contains a maker name", …)
Deno.test("callCount imagined → 1..1 ; 3 real items → 1..3", …)
Deno.test("canDiscard draft → ok", …)
Deno.test("canDiscard published today → refused", …)             // Review Focus 3
Deno.test("canDiscard published J+7 → refused ; J+8 → ok ; yesterday → ok", …)
Deno.test("canDiscard published today with same-title replacement → ok", …)
Deno.test("canDiscard with different-title replacement → refused", …)
Deno.test("secretsMatch: equal → true ; different length / null / empty expected → false", …)   // Review Focus 1
```

- [ ] **Step 2: Run to verify failure** — `deno test supabase/functions/daily-look-admin/look_test.ts` → échec, module introuvable.
- [ ] **Step 3: Implement `look.ts`**
- [ ] **Step 4: Run to verify pass** — même commande → 17 tests réussis.
- [ ] **Step 5: Commit**

```bash
git add supabase/functions/daily-look-admin/look.ts supabase/functions/daily-look-admin/look_test.ts
git commit -m "feat(daily-look): pure validation, prompt and discard rules"
```

---

### Task 3: La fonction `daily-look-admin`

**Files:**
- Create: `supabase/functions/_shared/fal-queue.ts`
- Create: `supabase/functions/daily-look-admin/index.ts`
- Modify: `supabase/config.toml` (déclarer la fonction avec `verify_jwt = false`)
- Create: `scripts/deploy-daily-look.sh` (calqué sur `scripts/deploy-tryon.sh`, même `PROJECT_REF`)

**Interfaces:**
- Consumes: tout `look.ts` (Tâche 2) ; tables et buckets (Tâche 1).
- Produces:
  - `_shared/fal-queue.ts` : `export async function falGenerate(opts: { apiKey: string; model: string; prompt: string; imageUrls: string[]; aspectRatio: "9:16"; timeoutMs: number }): Promise<{ imageUrl: string; attempts: number }>` — soumission puis attente sur la file fal, comme le fait `generateWithFal` dans `tryon-generate/index.ts` (l. 524 et suivantes, à lire comme référence, sans la modifier).
  - HTTP `POST /daily-look-admin`, en-tête `x-admin-secret`, corps `{ "action": … }` :
    - `quote` + `spec` → `{ calls: {min,max}, unit_cost_usd, estimate_usd: {min,max}, model }` ; n'appelle aucun fournisseur.
    - `generate` + `spec` + `confirmed_cost_usd` → refuse (409) si `confirmed_cost_usd` < `estimate_usd.max` ; sinon génère, téléverse dans `daily-looks-drafts/<look_date>/<uuid>.jpg`, insère la ligne `draft`, écrit `generation_costs` (`user_id` nul, `tier` = `daily_look`), renvoie `{ id, look_date, draft_url }` (URL signée 1 h).
    - `list_drafts` → brouillons avec URL signée 1 h.
    - `publish` + `id` → copie l'image vers `daily-looks/<look_date>.jpg`, met `image_path`, `status = 'published'`, `published_at` ; 409 lisible si un look publié existe déjà pour cette date (Review Focus 2).
    - `discard` + `id` (+ `replacement_id`) → applique `canDiscard`.
  - Réponses d'erreur : `{ error: <phrase>, code: <identifiant stable> }` ; 401 `unauthorized` identique que le secret soit absent ou faux ; 503 `not_configured` si `DAILY_LOOK_ADMIN_SECRET` n'est pas défini côté serveur.
  - Secrets lus : `DAILY_LOOK_ADMIN_SECRET`, `FAL_API_KEY`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, et `DAILY_LOOK_MODEL_EDIT` (défaut `fal-ai/nano-banana-2/edit`), `DAILY_LOOK_MODEL_TEXT`, `DAILY_LOOK_UNIT_COST_USD`.
  - Si `DAILY_LOOK_MODEL_TEXT` ou `DAILY_LOOK_UNIT_COST_USD` manquent, `quote` et `generate` répondent 503 `not_configured` en nommant la variable manquante : le modèle texte seul et son prix se décident d'après le relevé de prix au moment du premier lot, pas dans le code.

- [ ] **Step 1: Implement `_shared/fal-queue.ts` and `index.ts`**
- [ ] **Step 2: Type-check** — `deno check supabase/functions/daily-look-admin/index.ts` → aucune erreur.
- [ ] **Step 3: Run locally without secrets** — `supabase functions serve daily-look-admin --no-verify-jwt` puis, sans `DAILY_LOOK_ADMIN_SECRET` : `curl -s -X POST localhost:54321/functions/v1/daily-look-admin -d '{"action":"list_drafts"}'` → `{"error":…,"code":"not_configured"}`. Si la pile locale Supabase n'est pas disponible sur le poste, le dire dans le compte rendu et s'en tenir au `deno check` et aux tests de la Tâche 2.
- [ ] **Step 4: Commit**

```bash
git add supabase/functions/_shared/fal-queue.ts supabase/functions/daily-look-admin/index.ts supabase/config.toml scripts/deploy-daily-look.sh
git commit -m "feat(daily-look): admin edge function to generate, publish and discard looks"
```

- [ ] **Step 5: STOP — demander à l'utilisateur** de créer `DAILY_LOOK_ADMIN_SECRET` dans Supabase et dans son environnement local, puis l'accord pour déployer. Après accord : `./scripts/deploy-daily-look.sh`, puis vérifier (Review Focus 1) : appel sans en-tête → 401 `unauthorized` ; avec un secret faux → même réponse, octet pour octet.

---

### Task 4: Le script `scripts/daily-looks.py`

**Files:**
- Create: `scripts/daily-looks.py`
- Create: `scripts/daily_looks_lib.py` (fonctions pures)
- Test: `scripts/tests/test_daily_looks_lib.py`
- Create: `docs/marketing/daily-looks/README.md` (format de la fiche, cinq lignes d'usage)

**Interfaces:**
- Consumes: l'API HTTP de la Tâche 3. URL lue dans `DAILY_LOOK_ADMIN_URL`, secret dans `DAILY_LOOK_ADMIN_SECRET` (environnement uniquement ; absent → message clair et sortie 2, jamais d'invite qui l'afficherait).
- Produces:
  - Fiche de lot `docs/marketing/daily-looks/AAAA-Sww.json` : `{ "week": "2026-S52", "cast": { "<clé>": { "gender": "f"|"m", "description": "…" } | { "gender": …, "body_part_id": "…", "image_url": "…" } }, "looks": [ { "look_date", "model": "<clé du cast>", "title": {6 langues}, "style_note", "items": [ … comme `LookItem` … ] } ] }`.
  - `daily_looks_lib.py` : `load_lot(path) -> dict` ; `validate_lot(lot) -> list[str]` (dates en double, clé de mannequin inconnue, **alternance femme/homme rompue entre deux dates consécutives**, plus les règles de `validateLookSpec` reprises à l'identique) ; `to_specs(lot) -> list[dict]` ; `total_estimate(quotes) -> tuple[float, float]` ; `costs_match(confirmed: float, estimate_max: float) -> bool` (égalité au centime) ; `render_review_html(drafts) -> str`.
  - Sous-commandes : `validate <fiche>` ; `quote <fiche>` (appelle `quote` par look, affiche appels et coût min–max par look et au total) ; `generate <fiche> --date AAAA-MM-JJ --confirmed-cost X` ; `generate <fiche> --lot --confirmed-cost X` ; `review` (écrit `.build/daily-looks-review.html`, chemin affiché ; les URL signées n'apparaissent pas dans la sortie console) ; `publish --date` ; `discard --date [--replace-with-date]`.
  - `generate` refuse de partir, avant tout appel, si `validate_lot` renvoie une erreur ou si `costs_match` est faux ; en mode `--lot`, s'arrête au premier échec et indique ce qui a été facturé.

- [ ] **Step 1: Write the failing tests** (`unittest`, aucun réseau)

```python
def test_valid_lot_has_no_errors
def test_duplicate_date_is_reported                      # Review Focus 4
def test_missing_language_is_reported_with_look_date     # message contient la date et "title.it"
def test_unknown_cast_key_is_reported
def test_imagined_item_with_maker_is_reported
def test_same_gender_on_consecutive_dates_is_reported
def test_total_estimate_sums_min_and_max
def test_costs_match_exact_cent_only                     # 0.30 vs 0.30 → True ; 0.30 vs 0.31 → False ; 0.50 vs 0.30 → False
def test_generate_without_confirmed_cost_calls_nothing   # Review Focus 5 : client HTTP factice, 0 appel « generate »
def test_generate_with_wrong_cost_calls_nothing          # Review Focus 5
def test_generate_with_invalid_lot_calls_nothing
def test_review_html_lists_each_item_and_marks_imagined
```

- [ ] **Step 2: Run to verify failure** — `python3 -m unittest discover -s scripts/tests -p 'test_daily_looks_lib.py'` → erreurs d'import.
- [ ] **Step 3: Implement the library and the CLI** (bibliothèque standard seulement).
- [ ] **Step 4: Run to verify pass** — même commande → 12 tests réussis.
- [ ] **Step 5: Commit**

```bash
git add scripts/daily-looks.py scripts/daily_looks_lib.py scripts/tests/test_daily_looks_lib.py docs/marketing/daily-looks/README.md
git commit -m "feat(daily-look): local script to quote, generate, review and publish looks"
```

---

### Task 5: Première fiche de lot et premier look, avec l'utilisateur

**Files:**
- Create: `docs/marketing/daily-looks/<semaine>.json`

Cette tâche ne se déroule pas en autonomie : chaque étape payante ou publique attend un « oui ».

- [ ] **Step 1: Write the first lot sheet** : quatre mannequins inventés récurrents (deux femmes, deux hommes), sept jours, alternance un jour sur deux, pièces imaginées, plus les bijoux du catalogue quand ils s'y prêtent (essayables, sans nom de marque de vêtement). `python3 scripts/daily-looks.py validate <fiche>` → aucune erreur.
- [ ] **Step 2: Read today's prices** : `docs/marketing/prix-fournisseurs/AAAA-MM-JJ.md` (le relevé du 21/12 n'a lu ni fal ni Kie : relancer `python3 scripts/provider-prices.py`, et si la lecture échoue encore, le dire et lire le prix sur la page du fournisseur avec l'utilisateur). Proposer le modèle texte seul et son prix ; **l'utilisateur** renseigne `DAILY_LOOK_MODEL_TEXT` et `DAILY_LOOK_UNIT_COST_USD` dans les secrets Supabase.
- [ ] **Step 3: Quote** : `python3 scripts/daily-looks.py quote <fiche>` ; présenter coût par look, total, relances possibles.
- [ ] **Step 4: STOP — accord pour UN essai.** Puis `generate --date <premier jour> --confirmed-cost <devis de ce look>`, `review`, et montrer l'image à l'utilisateur.
- [ ] **Step 5: STOP — verdict de l'utilisateur** sur l'essai (qualité, fidélité, visage). S'il est bon : accord pour le reste du lot, `generate --lot`, `review`, publication des looks qu'il retient avec `publish --date`. Sinon : ajuster la consigne, nouvel accord avant toute relance.
- [ ] **Step 6: Verify as a stranger** : avec la clé anonyme, `select look_date, status from daily_looks` ne renvoie que des `published` ; l'image publique du jour s'ouvre ; un brouillon n'est pas lisible sans URL signée.
- [ ] **Step 7: Commit** la fiche de lot et noter dans `CLAUDE.md` (section Backend) la fonction `daily-look-admin`, ses secrets et la commande de relecture.

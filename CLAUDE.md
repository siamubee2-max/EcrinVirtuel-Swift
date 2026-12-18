# L'Écrin Virtuel — Swift (iOS)

## Build & Verification

**ALWAYS use Xcode (`xcodebuild`). NEVER `swift build`.**

```bash
xcodebuild build -project EcrinVirtuel.xcodeproj -scheme EcrinVirtuel \
  -configuration Debug -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath .build/DerivedData CODE_SIGNING_ALLOWED=NO
```

- Project: `EcrinVirtuel.xcodeproj` · Schemes: `EcrinVirtuel`, `RevenueCatUI`
- Targets: `EcrinVirtuel`, `EcrinVirtuelTests`
- Check result with `grep -E "BUILD SUCCEEDED|BUILD FAILED|error:"` — `xcodebuild ... | tail` masks the real exit code.

**⚠️ After EVERY `xcodegen generate`, run this — no exceptions:**

```bash
./scripts/fix-storekit-scheme-path.sh
```

XcodeGen rewrites the scheme's StoreKit reference to `../../EcrinVirtuel.storekit`
on every generation (confirmed 18/09/2026). Two levels up from
`EcrinVirtuel.xcodeproj/xcshareddata/xcschemes/` is the `.xcodeproj` bundle, not
the repo root — the path points at a file that does not exist. **Xcode reports
nothing**: it just runs with no StoreKit configuration, so on the simulator none
of the 11 products resolve, every screen falls back to its hardcoded prices, and
it looks identical to a RevenueCat or App Store Connect problem. Hours were lost
to this once. CI rejects a committed bad path (`pricing` job).

**Pricing grid — run before touching any price or credit count:**

```bash
python3 scripts/check-pricing-consistency.py
```

Cross-checks the app (`CreditsPack.all`, `PaywallView.allPlans`), the server
(`credit-generations` `VALID_PACKS`, `revenuecat-webhook` `planForProduct`) and
`EcrinVirtuel.storekit`. These drifted silently once — the app and server moved
to Spark 10 / Éclat 40 / Diamant 140 while the sandbox still advertised Éclat
70 + 5 offerts at 16,99 €. Runs in CI (`pricing` job, Ubuntu). It CANNOT see
App Store Connect, which is the fourth source and the only one the buyer reads:
compare its printed grid against the ASC product pages by hand.

**Privacy usage keys — XcodeGen drops what project.yml does not declare:**

```bash
python3 scripts/check-info-plist-keys.py
```

XcodeGen regenerates `Sources/App/Info.plist` from `project.yml` → `info.properties`.
A key added only to the plist vanishes on the next `xcodegen generate` — that is
how `NSPhotoLibraryAddUsageDescription` was lost in `ed529f8` (28/08/2026), and
iOS **kills the app** on "Enregistrer dans Photos" without it (builds 10021–10025).
Declare every usage key in `project.yml`; FR/EN texts live in
`Sources/Resources/InfoPlist.xcstrings`. Runs in CI (`pricing` job).

## Backend (Supabase)

- **CANONICAL project: `vffafgzlsmfecqejoytw`** (`https://vffafgzlsmfecqejoytw.supabase.co`, account sabrina930212@gmail.com, org `qdneeeodnfxspmjdkxtv`, eu-north-1). Restored 17 Aug 2026 from the 10 Aug backup of the former project.
- **Former projects are DEAD — never point the app at them**: `itjtshfzpknlzownpwte` ("lecrin-replit") and `amafgweelzayrjzemdtq` ("les crocs malins") sit in an old org (`akkfxbpatifhedlsfmgv`) paused behind unpaid invoices. Catalog images were re-uploaded: every `image_url` points at `vffafgzlsmfecqejoytw` public storage (`jewelry-images`, `ecrin-uploads`) — 164/165 present on 01/11/2026 (missing: `ecrin-uploads/wardrobe-models/men/men-bottoms-pantalon-a-pinces-flatlay.png`).
- Config in `Secrets.xcconfig` (gitignored): `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `REVENUECAT_IOS_KEY`. URL uses xcconfig escape `https:/$()/...` (`//` is a comment).
- Catalogue tables restored: `jewelry` (39 MONI'ATTITUDE rows), `clothing_catalog` (95 rows), `body_parts` (47 rows, 31 with an image). RLS + public SELECT, anon-readable. `public.users.id` is varchar = `auth.uid()::text`; `users.auth_id` (uuid, added in `swift_native_tables_adapted`) is what `resolveUsersRowID` queries.
- Edge functions (versioned in `supabase/functions/` — keep them in the repo; deploy what is in the repo): `tryon-generate` (v23+, 01/11/2026 — ONE call per provider, each with its own budget under a 125 s deadline: **fal** (standard → `fal-ai/nano-banana-2/edit`, premium → `fal-ai/gemini-3-pro-image-preview/edit`, 50 s) → **Gemini** `gemini-3.1-flash-image-preview` direct (30 s) → **OpenAI** `gpt-image-2` (rest). `gpt-image-1` is rejected by `/images/edits` since ~11/2026. Models overridable via secrets `GEMINI_IMAGE_MODEL` / `OPENAI_IMAGE_MODEL`. Credit refunded on any failure; errors return `{error: <French sentence for builds ≤ 10025>, code: <stable id for ≥ 10026>}`; founder bypass `siamubee2@gmail.com` / `monia.valenza@gmail.com` / `chrweber@skynet.be`), `tryon-health` (free read-only probe of the 3 provider keys + OpenAI image models — call it first when try-ons fail), `tryon-temp-purge` (deletes `tryon-temp` objects > 15 min; pg_cron job `tryon-temp-purge` hourly at :17), `credit-generations` (consommables IAP, grille du 31/08/2026, Diamant repassé à 150 le 10/11/2026 pour correspondre à la fiche ASC : spark=10/eclat=40/diamant=150 crédits — `VALID_PACKS` fait foi, jamais le client ; idempotent via `credit_transactions`), `delete-user-account`, `styliste-chat` (OpenAI → Gemini), `revenuecat-webhook` (abonnements : starter=25/premium=60/elite=100 crédits/mois à chaque renouvellement ; requires `RC_WEBHOOK_SECRET`, verify_jwt off).
- Storage buckets: `community-posts` (public), `tryon-temp` (**private** since 01/11/2026 — transient person/product photos, read by fal through signed URLs, purged hourly), `tryon-results`, `gift-previews` (private).
- AI secrets (FAL_API_KEY, GOOGLE_API_KEY, OPENAI_API_KEY, RC_WEBHOOK_SECRET) live ONLY in Supabase Edge Function secrets — never in the IPA / source. They must be re-entered on the new project (Dashboard → Functions → Secrets).
- **Provider accounts are the #1 outage cause.** 10/10 and 01/11/2026: fal locked the account ("Exhausted balance"); Gemini answered 429 (quota/billing); OpenAI rejected `gpt-image-1`. Turn on auto-top-up at fal, billing on the Google AI project, and check `tryon-health` + `select provider, success, count(*) from generation_costs group by 1,2` after any incident.
- **Email OTP login**: template `supabase/templates/otp_code.html` ({{ .Token }}) is live, SMTP = Resend, but the sender is still `onboarding@resend.dev` (Resend TEST mode) → codes are NOT delivered to real users (verified 01/11/2026: Resend 550 "use our testing email address"). Verify `inferencevision.store` in Resend → Domains, set `admin_email` to an address on it, `supabase config push`.
- **Tables without RLS** (`creatives`, `studio_notes`, `brands`, `content_backlog`, `social_schedule`, `jewelry_names_backup_20260826`) are read/written by **n8n with the anon key**. Fix pending in `supabase/pending/021_rls_marketing_tables.sql` — switch n8n to the service_role key FIRST or the workflows break.
- `redeem_referral` (anonymous callers allowed on purpose — the app redeems before sign-up): referrer credited at most 10 times total and 3 times / 24 h (migration 020).

## App Store compliance (audit 3 July 2026)

**APPROVED by App Review (October 2026)** after the rejection fixed in PR #7. Keep every item below intact in later builds — they are what got it through.


- **UGC moderation (guideline 1.2)**: Community feed has per-post "…" menu → report (5 reasons) + block author, wired to `CommunityViewModel.report/blockAuthor` and `SupabaseService.reportPost` (table `post_reports`). Feed renders `visiblePosts` (excludes blocked/reported). Terms `terms.html` §5 states zero-tolerance policy. NOTE: sample-seed posts aren't in `community_posts`, so the FK-guarded server insert only persists for real user posts — UI masking always works.
- **Info.plist**: `NSPhotoLibraryAddUsageDescription` — was MISSING from builds 10021–10025 (dropped by XcodeGen), restored in 1.0.1 (10026) via `project.yml` + `InfoPlist.xcstrings`, guarded by `scripts/check-info-plist-keys.py`. App saves try-ons via `UIImageWriteToSavedPhotosAlbum` / `PHPhotoLibrary.addOnly`. `ITSAppUsesNonExemptEncryption=false`. Privacy manifest `Sources/Resources/PrivacyInfo.xcprivacy` (tracking=false).
- **Legal URLs** (checked 01/11/2026): only the `.html` pages answer — `inferencevision.store/ecrin/privacy.html` and `/ecrin/terms.html` (200). `/ecrin/privacy`, `/ecrin/terms`, `/privacy`, `/terms`, `/faq` are **404**. Since 1.0.1 the app links to the `.html` URLs. The App Store description still cites `/privacy`, `/terms`, `/faq` → fix the text in App Store Connect or add redirects on the site. Share links `/ecrin/gift/<id>` and `/ecrin/wedding/<id>` are 404 for people without the app.
- **Paywall (3.1.2)**: PaywallView + CreditsPackView show auto-renew disclosure + CGU/Confidentialité links + "Restaurer mes achats".
- **Weather attribution**: Open-Meteo credit shown in `LookDuJourCard` (data source disclosure).
- **DEV skip-login** in `LoginView` is `#if DEBUG` only (stripped from Release).

## Génération d'images et de vidéos : choisir le fournisseur le moins cher

Avant CHAQUE génération d'image ou de vidéo (contenus de Lou), lire le relevé du jour
`docs/marketing/prix-fournisseurs/AAAA-MM-JJ.md`. S'il n'existe pas encore, le produire :
`python3 scripts/provider-prices.py`. Il compare fal.ai, kie.ai et openrouter.ai (lecture
automatique) ; higgsfield.ai se lit via le connecteur Higgsfield (`models_explore`, crédits).
Utiliser le fournisseur le moins cher POUR LE MÊME MODÈLE et les mêmes réglages (résolution, durée) :
les prix « dès » sont des paliers minimum, pas un tarif comparable à un autre réglage.
Si le moins cher n'a pas le modèle exact, le dire à l'utilisateur au lieu de changer de rendu en silence.
Les clés ne se lisent, ni ne s'impriment, ni ne se commitent jamais.

**BUDGET SERRÉ : aucune génération payante sans accord explicite.** Avant tout appel qui consomme de l'argent
(fal, Kie, OpenRouter, Higgsfield, ElevenLabs, HeyGen, n8n qui les appelle), annoncer le coût estimé, le nombre
d'appels et les relances possibles, puis attendre le « oui » de l'utilisateur. Pas de relance « pour essayer »
sans accord : une relance se paie aussi. Préférer un seul essai court avant de lancer un lot, et ne jamais
lancer plusieurs variantes en parallèle. La tâche quotidienne de prix ne génère rien : elle lit seulement des prix.

## Conventions

- Logging: `os.Logger` (subsystem `com.ecrin.jewelry`, category per feature). No `print()` in production code.
- Try-on / result images: vertical **9:16** (`aspectRatio(9.0/16.0, contentMode: .fit)`).
- Communicate in French; code/comments in English.

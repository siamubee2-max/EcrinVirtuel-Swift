# L'Écrin Virtuel — corrections du 1er novembre 2026

Branche : `fix/prospect-ready-photos-fallback-links` (partie de `a017e98`, build 10025). `main` n'est pas touchée.

## ⚠️ À faire par Christophe, en priorité (paiements, comptes)

1. **fal.ai : le compte est bloqué** (« User is locked. Exhausted balance »). Recharge le solde et active la recharge automatique : fal.ai → Dashboard → Billing.
2. **Google AI (Gemini) : quota dépassé (429).** Active la facturation sur le projet de la clé `GOOGLE_API_KEY` (aistudio.google.com → Billing), sinon ce secours reste inutilisable.
3. **Connexion par e-mail : les codes ne partent pas aux vraies utilisatrices.** L'expéditeur SMTP est encore `onboarding@resend.dev`, le domaine de test de Resend. Les étapes :
   - [ ] Resend → Domains → ajouter `inferencevision.store`, poser les enregistrements DNS (SPF, DKIM) et attendre « Verified ».
   - [ ] Dans `supabase/config.toml`, remplacer `admin_email` par par exemple `ecrin@inferencevision.store`.
   - [ ] Lancer `RESEND_SMTP_PASS=re_… supabase config push` (relire le diff).
   - [ ] Tester avec ta propre adresse : le code à 6 chiffres doit arriver, et l'e-mail doit contenir le code, pas un lien.
   - [ ] En attendant : Sign in with Apple fonctionne, et l'essai sans compte aussi.
4. **n8n puis RLS** : remplace la clé `anon` par la clé `service_role` dans les credentials Supabase de tes workflows n8n, puis applique `supabase/pending/021_rls_marketing_tables.sql`.
5. **Fiche App Store** : la description cite `inferencevision.store/privacy`, `/terms` et `/faq`, qui renvoient 404. Remplace-les par `/ecrin/privacy.html` et `/ecrin/terms.html`, ou ajoute des redirections sur le site. Il manque une page FAQ.

Tant que 1 et 2 ne sont pas faits, les essayages passent par OpenAI (`gpt-image-2`). Ça marche (testé : 16 s), mais ça coûte plus cher par image. Pour vérifier l'état des clés à tout moment, appelle la fonction `tryon-health` : elle est gratuite et ne génère rien.

## Ce qui a été corrigé

| | Correction | Où | Statut |
|---|---|---|---|
| 1 | Plantage « Enregistrer dans Photos » : `NSPhotoLibraryAddUsageDescription` restaurée (FR/EN), déclarée dans `project.yml` pour que XcodeGen ne la supprime plus, avec un garde-fou en CI (`scripts/check-info-plist-keys.py`, qui échoue sur l'ancien code). | App 1.0.1 (10026) | Code prêt, **à compiler** |
| 2 | Liens CGU et Confidentialité (paywall, packs, onboarding, login) vers les pages `.html` qui répondent. | App | Code prêt |
| 3 | Messages d'erreur d'essayage clairs, en FR et EN, qui disent bien « aucun crédit débité » : hors ligne, délai dépassé, service indisponible. | App | Code prêt |
| 4 | Vraie cascade fal → Gemini → OpenAI : un appel par fournisseur, un timeout pour chacun, échéance globale de 125 s, crédit remboursé sur tout échec. OpenAI passé sur `gpt-image-2`, car `gpt-image-1` est refusé. | `tryon-generate` v23 | **En prod**, testé |
| 5 | Fonction `tryon-health` : sonde gratuite des 3 clés. | Supabase | En prod |
| 6 | Bucket `tryon-temp` rendu privé, purge des photos de plus de 15 min toutes les heures (pg_cron), 4 photos orphelines supprimées. | Supabase | En prod, testé |
| 7 | Parrainage : la marraine est créditée au plus 3 fois par 24 h (en plus du plafond de 10). Aucun changement pour l'app. | Supabase | En prod, testé |
| 8 | CLAUDE.md corrigé et complété (pannes fournisseurs, OTP, RLS). | Repo | Fait |

## Compatibilité avec le build publié (10025)

`tryon-generate` garde le même contrat : même requête, réponse `{result, provider}`, mêmes mots-clés `quota_exceeded` et `unauthorized`. Seul le texte d'échec change : il est désormais en français et compréhensible. Le bucket privé n'est lu que par la fonction, via des URL signées. `redeem_referral` garde la même signature, les mêmes erreurs et le même +3 pour la filleule.

## Incident pendant le travail

À 10:26 UTC, la v21 a renvoyé 503. La cause n'était pas le code : les trois fournisseurs étaient en panne de compte. J'ai remis la v20 (qui échouait aussi), puis déployé la v23 avec `gpt-image-2` à 10:31. L'essayage est indisponible depuis que fal a épuisé son solde, après le dernier succès de 09:52, et il est rétabli depuis 10:31 via OpenAI. Aucune vraie utilisatrice n'a appelé la fonction pendant ce créneau (table `generation_costs`).

## Publier la mise à jour 1.0.1 (10026)

1. Ouvrir `EcrinVirtuel.xcodeproj` sur la branche `fix/prospect-ready-photos-fallback-links`. Si tu relances `xcodegen generate`, lance ensuite `./scripts/fix-storekit-scheme-path.sh`.
2. Vérifier :
   ```bash
   python3 scripts/check-info-plist-keys.py
   python3 scripts/check-pricing-consistency.py
   xcodebuild build -project EcrinVirtuel.xcodeproj -scheme EcrinVirtuel -configuration Debug \
     -destination 'generic/platform=iOS Simulator' -derivedDataPath .build/DerivedData \
     CODE_SIGNING_ALLOWED=NO 2>&1 | grep -E "BUILD SUCCEEDED|BUILD FAILED|error:"
   ```
3. Tester sur un iPhone réel :
   - un essayage, puis « Enregistrer dans Photos » : l'alerte d'autorisation doit apparaître, sans plantage ;
   - mode avion pendant un essayage : message « Pas de connexion Internet » ;
   - les liens CGU et Confidentialité du paywall s'ouvrent ;
   - un achat sandbox : un Spark à 2,99 € avec un compte testeur Sandbox, puis « Restaurer mes achats ».
4. Si tout est bon, merger dans `main` (avec ton accord).
5. Xcode → Product → Archive (Any iOS Device, Release), puis Distribute App → App Store Connect → Upload.
6. App Store Connect → TestFlight : attendre la fin du traitement, répondre à la question de conformité export (`ITSAppUsesNonExemptEncryption = false` est déjà déclaré), installer via TestFlight et refaire le test de l'étape 3.
7. App Store Connect → L'Écrin → « + Version » 1.0.1 → choisir le build 10026, coller les notes ci-dessous, corriger les URL de la description (point 5 plus haut), puis Soumettre pour vérification.

### Notes de version (FR)

> **Nouveautés de la version 1.0.1**
> • Vous pouvez de nouveau enregistrer vos essayages dans votre photothèque en toute fiabilité.
> • Essayages plus fiables : si un service est momentanément indisponible, l'app bascule automatiquement sur une solution de secours.
> • Messages plus clairs en cas de souci de connexion, avec la garantie qu'aucun crédit n'est débité si l'essayage n'aboutit pas.
> • Les liens vers les Conditions générales et la Politique de confidentialité s'ouvrent correctement.
> • Corrections et améliorations de stabilité.

### Release notes (EN)

> **What's new in 1.0.1**
> • Saving your try-ons to your photo library works reliably again.
> • More reliable try-ons: if a service is briefly unavailable, the app automatically switches to a backup.
> • Clearer messages when there's a connection problem — and no credit is ever used if a try-on doesn't complete.
> • Terms of Use and Privacy Policy links now open correctly.
> • Stability fixes and improvements.

## Non fait, ou impossible depuis cette session

- **Compilation `xcodebuild` et tests sur simulateur** : l'écran du Mac était verrouillé, Simulator ne propose aucun appareil, et le shell de cette session est sous Linux, sans SDK iOS. La partie Swift a été relue à la main mais **n'a pas été compilée**.
- RLS des 6 tables marketing : en attente de ton action sur n8n (point 4).
- Paiements fal et Google : je ne peux pas les faire.
- Le fichier `Sources/Resources/Localizable.xcstrings` était déjà modifié avant moi (+24 569 / −24 734 lignes, probablement Xcode). Je ne l'ai pas inclus dans les commits.
- Note Git : le dossier monté m'interdit de supprimer des fichiers. Les verrous et fichiers temporaires créés par Git ont été déplacés dans `.git/claude-trash/` : tu peux supprimer ce dossier.

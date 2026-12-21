# Looks du jour : fiche de lot et script

Une fiche par semaine : `docs/marketing/daily-looks/AAAA-Sww.json`.

```json
{
  "week": "2026-S53",
  "cast": {
    "f1": { "gender": "f", "description": "A woman in her thirties, dark hair" },
    "m1": { "gender": "m", "body_part_id": "…", "image_url": "https://…" }
  },
  "looks": [
    {
      "look_date": "2026-12-28",
      "model": "f1",
      "title": { "fr": "…", "en": "…", "de": "…", "es": "…", "it": "…", "pt": "…" },
      "style_note": "soft light",
      "items": [
        { "kind": "jewelry", "catalog_id": "…", "maker": "<créateur>", "name": { "fr": "…", "…": "…" },
          "description": null, "reference_url": "https://…" },
        { "kind": "clothing", "catalog_id": null, "maker": null, "name": { "fr": "…", "…": "…" },
          "description": "A long linen dress", "reference_url": null }
      ]
    }
  ]
}
```

Règles : six langues partout (`fr en de es it pt`), 1 à 8 pièces par look, une date par look,
et un mannequin féminin et un mannequin masculin en alternance sur deux jours consécutifs.

Le script lit `DAILY_LOOK_ADMIN_URL` et `DAILY_LOOK_ADMIN_SECRET` dans l'environnement (jamais en argument).
L'URL doit commencer par `https://` (seuls `http://localhost` et `http://127.0.0.1` sont acceptés, pour les tests) : sinon le script s'arrête avant toute requête.

Secrets de la fonction (Dashboard → Edge Functions → Secrets), un prix par modèle : `DAILY_LOOK_MODEL_TEXT` + `DAILY_LOOK_UNIT_COST_USD` (look sans image de référence), `DAILY_LOOK_MODEL_EDIT` + `DAILY_LOOK_UNIT_COST_EDIT_USD` (look avec images de référence). Un look dont le modèle ou le prix n'est pas configuré est refusé (503 `not_configured`, secret nommé) avant tout appel au fournisseur.

## Usage

1. `python3 scripts/daily-looks.py validate fiche.json` : contrôle la fiche, sans réseau.
2. `python3 scripts/daily-looks.py quote fiche.json` : appels et coût min-max par look et au total.
3. `python3 scripts/daily-looks.py generate fiche.json --date AAAA-MM-JJ --confirmed-cost X` (ou `--lot`) : payant, refusé si `X` n'est pas le devis maximal au centime ; faites un seul essai avant un lot. Après un `--lot` interrompu (échec, délai dépassé), ne relancez pas le lot : continuez look par look avec `--date`, après avoir vérifié l'état avec `review`. Un échec indique « facturé », « non facturé » ou « facturation inconnue » (délai, erreur réseau, page d'erreur sans JSON) : dans ce dernier cas, vérifiez chez le fournisseur avant de relancer.
4. `python3 scripts/daily-looks.py review` : page de relecture des brouillons.
5. `publish --date AAAA-MM-JJ` publie l'unique brouillon de la date ; s'il y en a plusieurs, le script les liste (id, date de création) et demande `--id`. `publish --id ID` publie ce brouillon.
6. `discard --date AAAA-MM-JJ` retire le look **publié** de la date, à défaut l'unique brouillon (sinon il liste et demande `--id`). `discard --date AAAA-MM-JJ --replace` remplace le look publié par l'unique brouillon de la date (plusieurs brouillons : `--replacement-id`). `--id` et `--replacement-id` désignent directement les looks. Les ids viennent toujours du serveur (action `list_looks`), jamais de l'index local `.build/daily-looks-index.json`, qui n'est qu'un journal.

Les noms des pièces ne doivent contenir aucune marque ni nom de créateur : ils sont envoyés tels quels au modèle d'image.
Une pièce imaginée (`catalog_id` et `maker` à `null`) n'a ni créateur ni prix, seulement une description.
Les URL signées des brouillons ne figurent que dans `.build/daily-looks-review.html`, jamais dans la console.
Un nom de créateur (`maker`) sur une pièce du catalogue exige l'accord de ce créateur : sans accord, laissez la pièce sans `maker` et nommez-la de façon neutre.

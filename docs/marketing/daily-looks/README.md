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
        { "kind": "jewelry", "catalog_id": "…", "maker": "Atelier", "name": { "fr": "…", "…": "…" },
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

## Usage

1. `python3 scripts/daily-looks.py validate fiche.json` : contrôle la fiche, sans réseau.
2. `python3 scripts/daily-looks.py quote fiche.json` : appels et coût min-max par look et au total.
3. `python3 scripts/daily-looks.py generate fiche.json --date AAAA-MM-JJ --confirmed-cost X` (ou `--lot`) : payant, refusé si `X` n'est pas le devis maximal au centime ; faites un seul essai avant un lot.
4. `python3 scripts/daily-looks.py review`, puis `publish --date AAAA-MM-JJ` ou `discard --date AAAA-MM-JJ [--replace-with-date AAAA-MM-JJ]`.

Les noms des pièces ne doivent contenir aucune marque ni nom de créateur : ils sont envoyés tels quels au modèle d'image.
Une pièce imaginée (`catalog_id` et `maker` à `null`) n'a ni créateur ni prix, seulement une description.
Les URL signées des brouillons ne figurent que dans `.build/daily-looks-review.html`, jamais dans la console.

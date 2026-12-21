# Le look du jour éditorial — note de conception

Date : 21/12/2026 · Taille : projet · Statut : à valider

## Pourquoi

Objectif de l'utilisateur : faire de L'Écrin Virtuel l'app de mode
incontournable, dans cet ordre : 1) le rendez-vous quotidien, 2) les pièces
d'artisans, 3) le partage. Ce document couvre l'étape 1.

Constat (code au 21/12/2026) : le rendez-vous quotidien actuel
(`LookDuJourCard`) propose des vêtements selon la météo, sans bijou, après une
activation par localisation, avec une notification au texte fixe à 8 h. Il ne
touche pas à ce que l'app fait de mieux et rien n'y change assez d'un jour à
l'autre pour donner envie de rouvrir.

Idée de l'utilisateur : **chaque jour, un look différent sur un des mannequins
de l'app, habillé de la tête aux pieds, avec ou sans accessoires (bijoux, sac,
etc.)**. Décisions prises avec lui : le look est **éditorial** (le même pour
tout le monde, pas généré par personne) ; il est **préparé par lots et validé
par lui** avant publication.

## Buts

- Une image de mode neuve chaque jour, visible dès l'ouverture de l'app.
- Une notification du matin qui nomme le look du jour.
- Chaque pièce du look est identifiée ; les pièces réelles du catalogue s'essaient sur soi, les pièces imaginées sont montrées comme inspiration.
- Aucune image publiée sans validation humaine.
- Coût de génération indépendant du nombre d'utilisateurs.
- Savoir si le rendez-vous fonctionne (vues et essais par jour).

## Hors périmètre

- Looks personnalisés par utilisateur.
- Variantes selon la météo (un seul look par jour en première version).
- Fiches artisans, commission, Boutique : étape 2. La première version prévoit
  seulement la place du nom du créateur sur chaque pièce.
- Partage vidéo du look : étape 3.
- Modification de la carte météo existante (`LookDuJourCard`) : elle reste,
  inchangée, sous le look éditorial.

## Échec même si ça marche

- Une image ratée ou une pièce « inventée » par l'IA publiée sous le nom d'une
  vraie marque ou d'un artisan.
- Un jour sans look qui laisse un trou ou une erreur en haut de l'écran.
- Une notification qui annonce un look que l'app n'affiche pas.
- Une clé de fournisseur d'images lue, imprimée ou commitée.
- Une génération payante lancée sans devis annoncé ni accord explicite.

## Contraintes

- Budget serré : avant chaque lot, lire le relevé de prix du jour
  (`docs/marketing/prix-fournisseurs/AAAA-MM-JJ.md`, sinon
  `python3 scripts/provider-prices.py`), annoncer coût estimé, nombre d'appels
  et relances possibles, attendre le « oui ». Un seul essai avant un lot, jamais
  de variantes en parallèle.
- Les clés des fournisseurs d'images vivent uniquement dans les secrets des
  fonctions Supabase. Le script local ne les voit jamais.
- Projet Supabase canonique : `vffafgzlsmfecqejoytw`. Les fonctions sont
  versionnées dans `supabase/functions/`, les migrations dans
  `supabase/migrations/` (prochaine : `021` est déjà prise en attente dans
  `supabase/pending/`, utiliser `022`).
- Image du look en 9:16.
- App localisée en six langues (fr, en, de, es, it, pt) ; textes d'interface
  dans `Localizable.xcstrings` via `L10n`.
- Pas de suivi publicitaire : le manifeste de confidentialité déclare
  `tracking = false`. La mesure reste agrégée et anonyme.
- L'app ne contient aujourd'hui aucun outil de mesure d'usage.

## Approches envisagées

1. **Table des looks sur Supabase, lots préparés et validés à la main.**
   *Retenue par l'utilisateur.* Changer les looks ne demande pas de nouvelle
   version ; chaque image passe sous son œil.
2. **Looks embarqués dans l'app.** Écartée : chaque lot exigerait une version et
   une review Apple.
3. **Génération automatique chaque nuit sans relecture.** Écartée : une image
   ratée partirait chez tout le monde, sous le nom d'un artisan à terme.

## Conception

### 1. Données (Supabase)

Table `daily_looks` :

| Colonne | Type | Rôle |
|---|---|---|
| `id` | uuid | clé |
| `look_date` | date | jour d'affichage ; unique parmi les looks publiés |
| `status` | text | `draft` ou `published` |
| `title` | jsonb | titre court par langue : `{"fr": "Trench camel et créoles dorées", "en": "…", …}` |
| `image_path` | text | chemin dans le bucket `daily-looks` |
| `model_ref` | uuid, nullable | mannequin utilisé (nul = mannequin inventé) : `id` d'une ligne `body_parts` globale (`user_id IS NULL`) de type `corps_entier` — 17 existent au 21/12/2026, toutes avec image |
| `items` | jsonb | liste ordonnée des pièces (voir ci-dessous) |
| `created_at`, `published_at` | timestamptz | suivi |

Une pièce dans `items` :
`{"kind": "clothing" | "jewelry" | "accessory", "catalog_id": "<uuid ou null>", "name": {"fr": "…", …}, "maker": "<nom du créateur ou null>"}`.
`catalog_id` pointe vers `clothing_catalog` ou `jewelry` selon `kind` ; `null` =
pièce montrée mais non essayable (un sac hors catalogue, par exemple). Pour un
bijou, comparer sur la chaîne brute de `jewelry.id` (l'app la décode en String
et retombe sur un UUID aléatoire si elle n'en est pas un). Il n'existe pas de
lecture par identifiant : l'app charge le catalogue entier et filtre.

- RLS activée. Lecture publique (anon) des seules lignes `published`. Écriture
  réservée au rôle de service.
- Bucket de stockage public `daily-looks` pour les images publiées. Les
  brouillons vont dans un bucket **privé** `daily-looks-drafts`, lus par URL
  signée ; `publish` copie l'image vers le bucket public. (Un objet d'un bucket
  public est lisible par quiconque connaît son chemin.)

Table `daily_look_stats` (mesure agrégée) : `look_date`, `views`, `try_taps`,
`notification_opens`. Une fonction RPC `log_daily_look_event(look_date, kind)`
incrémente un compteur ; appelable en anonyme, bornée (types d'événements
fixes, date limitée à aujourd'hui ± 1 jour). Aucun identifiant d'utilisateur ni
d'appareil stocké.

### 2. Préparation d'un lot

- **Fiche de lot** : un fichier JSON par semaine dans
  `docs/marketing/daily-looks/AAAA-Sww.json`, une entrée par jour : date,
  mannequin, pièces (références catalogue ou texte libre), titres dans les six
  langues, consigne de style. Rédigée par Claude ou par l'utilisateur.
- **Fonction serveur `daily-look-admin`** (nouvelle, dans
  `supabase/functions/`) : protégée par un secret d'administration dédié
  (`DAILY_LOOK_ADMIN_SECRET`, stocké côté Supabase ; côté poste, dans une
  variable d'environnement locale jamais commitée). Trois actions :
  `generate` (compose l'image à partir du mannequin et des images des pièces
  et crée la ligne en `draft`), `publish` (passe un brouillon en `published`),
  `discard`. Les coûts sont inscrits dans `generation_costs` (`user_id` nul).
  **`tryon-generate` ne sait pas faire ce travail tel quel** : elle accepte une
  photo et une seule image de référence, avec une consigne réservée aux bijoux,
  et exige un compte, des crédits et App Attest. `daily-look-admin` a donc sa
  propre consigne et son propre appel ; la partie « appel fournisseur » de
  `tryon-generate` est à extraire dans un module partagé plutôt qu'à recopier.
  Deux voies possibles, à trancher au premier essai payant : un seul appel avec
  plusieurs images de référence, ou une pièce par appel à la suite (c'est ce que
  fait l'app pour une tenue). **Le devis d'un look va donc de 1 à N appels**, N
  étant le nombre de pièces ; `quote` doit afficher la fourchette.
  `discard` est refusé sur un look publié daté d'aujourd'hui ou des 7 jours à
  venir, sauf remplacement dans le même appel par une image gardant le même
  titre : des téléphones ont déjà programmé sa notification.
- **Script `scripts/daily-looks.py`** : sous-commandes `quote` (lit la fiche et
  le relevé de prix, affiche le devis, ne génère rien), `generate --date` (un
  seul look), `generate --lot` (toute la fiche, refuse de partir sans
  `--confirmed-cost <montant>` égal au devis), `review` (fabrique une page HTML
  locale montrant les brouillons avec leurs pièces), `publish --date`,
  `discard --date`.
- **Règle de relecture** : on valide que chaque pièce nommée est reconnaissable
  et fidèle, que le mannequin n'a pas de défaut visible, que rien n'a été
  ajouté. Une image refusée se relance (payant, sur accord) ou le jour reste
  sans look.

### 3. Dans l'app

- **Emplacement** : première place de l'onglet Essayage (`TryOnView`), au-dessus
  de `LookDuJourCard`. Grande image 9:16, titre du jour, date.
- **Ouverture** : toucher l'image ouvre le look en plein écran avec la liste des
  pièces : nom, créateur s'il y en a un, et un bouton « Essayer sur moi » pour
  les pièces dotées d'un `catalog_id`. Un bijou ouvre l'essayage avec ce bijou
  présélectionné (`TryOnView(preselectedJewelry:)` existe) ; un vêtement ouvre
  l'essayage rapide avec cette pièce
  (`QuickTryOnView(preselectedItem: .catalog(...))` existe ; `TryOnView` ne
  traite que les bijoux). L'essayage utilise les crédits habituels.
- **Pas de look publié pour aujourd'hui, ou réseau absent sans cache** : le bloc
  n'apparaît pas ; l'écran est celui d'aujourd'hui. Le dernier look chargé est
  gardé en cache pour l'affichage hors ligne du même jour.
- **Notification** : aujourd'hui `LookNotificationService` programme une seule
  demande répétée chaque jour à 8 h ; une demande répétée ne peut pas sauter de
  dates. Elle est donc remplacée par des notifications datées, reprogrammées à
  chaque lancement quand l'option est activée : pour les 7 prochains jours, le
  titre du look publié ce jour-là dans la langue de l'appareil, ou le texte
  générique actuel s'il n'y en a pas ; pour les jours 8 à 30, le texte
  générique. Conséquence assumée : sans ouverture de l'app pendant 30 jours,
  les notifications s'arrêtent (elles se répètent sans fin aujourd'hui).
  `rescheduleIfNeeded()` n'agit aujourd'hui que si rien n'est en attente : la
  reprogrammation à chaque lancement est une logique nouvelle.
  Toucher la notification ouvre l'onglet Essayage sur le look du jour. L'app
  n'a aujourd'hui aucun gestionnaire de toucher de notification
  (`UNUserNotificationCenterDelegate` absent) : c'est à construire.
- **Activer la notification** : l'option n'est proposée aujourd'hui que dans la
  carte météo après activation de la localisation, et après un résultat
  d'essayage. Le bloc du look éditorial porte son propre interrupteur.
- **Mesure** : un événement `view` à la première apparition du bloc dans la
  journée, `try_tap` sur « Essayer sur moi », `notification_open` à l'ouverture
  par notification. Envoi au mieux, jamais bloquant, jamais relancé en boucle.

### 4. Ordre de livraison

1. Données et fonction serveur, plus le script : permet de produire et valider
   un premier look sans toucher à l'app.
2. Bloc dans l'app et écran du look.
3. Notifications nommées et mesure.

Chaque étape se livre et se vérifie seule.

## Choix de Claude (à corriger si besoin)

- Le look éditorial s'affiche au-dessus de la carte météo, qui reste inchangée.
- Un seul look par jour, pas de variante météo.
- Relecture par page HTML locale plutôt que par un écran caché dans l'app.
- Mesure par compteurs agrégés côté serveur plutôt qu'un outil d'analyse tiers.
- Titres rédigés à la main dans la fiche de lot, pas générés à la volée.
- Fuseau du « jour » : celui de l'appareil.
- Notifications datées sur 30 jours plutôt que répétées sans fin (voir § 3).
- Un look publié des 7 prochains jours ne se retire pas, il se remplace.
- Brouillons dans un bucket privé séparé.

## Laissé au développement

- Le modèle d'image et le fournisseur exacts, choisis au moment du lot d'après
  le relevé de prix, et la façon de fournir plusieurs pièces de référence à la
  génération (un appel unique ou une composition préalable).
- La mise en page précise du bloc et de l'écran du look, dans la charte
  existante (`EcrinColor`, `EcrinFont`, `EcrinSpacing`).
- La durée de vie du cache local.

## Mannequins et pièces inventés (décision du 21/12)

Réponse de l'utilisateur à la question des marques : **Claude peut inventer des
mannequins et imaginer des pièces de catalogue.** Conséquences :

- Un look peut mêler trois sortes de pièces : pièce réelle du catalogue
  (`catalog_id` renseigné, essayable), pièce réelle d'artisan (étape 2, fidèle
  à sa photo, `maker` renseigné), **pièce imaginée** (`catalog_id` nul, `maker`
  nul, décrite en texte dans la fiche de lot).
- Une pièce imaginée ne porte **jamais** le nom d'une marque ou d'un créateur
  réel, ni un prix, et n'a pas de bouton « Essayer sur moi ». Elle est affichée
  comme inspiration, pas comme article disponible.
- Aucune marque du catalogue de vêtements actuel n'est nommée dans un look tant
  que son accord n'est pas acquis : ses pièces peuvent servir de pièces
  essayables, affichées sans nom de marque.
- Le mannequin peut être une ligne `body_parts` existante ou un **mannequin
  inventé**, décrit en texte dans la fiche. `model_ref` devient nullable.
  Alternance femme / homme un jour sur deux, dans les deux cas.
- Un look entièrement inventé (mannequin et pièces décrits en texte) se génère
  en **un seul appel, sans image de référence** : c'est le cas le moins cher.
  Les images de référence ne servent que pour les pièces réelles, où la
  fidélité compte.
- Pour que le rendez-vous ait des visages reconnaissables, la première fiche de
  lot définit une petite distribution de mannequins inventés récurrents (choix
  de Claude : deux femmes, deux hommes), chacun décrit une fois et repris tel
  quel. La constance d'un visage d'une image à l'autre n'est pas garantie sans
  image de référence : à juger sur le premier lot.

## Questions ouvertes pour l'utilisateur

Aucune au 21/12/2026. Réponses reçues : alterner femme et homme ; mannequins
et pièces peuvent être inventés (section précédente).

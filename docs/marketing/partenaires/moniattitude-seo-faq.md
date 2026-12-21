# moniattitude.com — FAQ et données structurées à coller dans Hostinger

Rédigé le 21/12/2026 à partir du site en ligne (accueil, ateliers, contact, boutique).
Tout ce qui est entre **[crochets]** n'est pas sur le site : à compléter ou retirer avant publication.
Ne publier aucune phrase dont l'information n'est pas vraie.

---

## 0. Corrections rapides (éditeur Hostinger)

### Publié le 21/12/2026 (vérifié sur le site en ligne)

| Où | Avant | Maintenant |
|---|---|---|
| Accueil → Paramètres SEO → description | 219 caractères, coupée dans Google | « Bijoux artisanaux uniques faits main à Genly (Belgique) : pierres semi-précieuses, résine UV, ateliers pour créer votre bijou et bons cadeaux. » (142 car.) |
| Accueil → « Moni'attitude » du pied de page | 2ᵉ H1 | Paragraphe 1, blanc, gras (même aspect) — un seul H1 sur la page |
| Bouton « Achetez ici » (carte Bons Cadeaux) | `/bon-cadeau`, **page 404** | page Contact (`/contact-bijoux-artisanaux-ateliers`) |
| Icônes réseaux du pied de page | accueil de chaque réseau | Facebook `profile.php?id=100071337460239`, Instagram `moniattitude.bijouxcreatifs`, TikTok `@niams007` |
| Plus → Intégrations → Code personnalisé | rien | bloc `JewelryStore` de la section 2a, adresse et réseaux compris |

### Reste à faire

| Où | Aujourd'hui | À mettre |
|---|---|---|
| Accueil → H1 du haut | « Moni'attitude » | « Bijoux artisanaux faits main à Genly » (le nom reste dans le logo et le titre) — choix éditorial |
| Page « Bons cadeaux » | n'existe pas ; le bouton renvoie vers Contact | page avec montants et validité, ou une phrase sur la page Contact : **[montants, validité]** |
| Contact → Horaires | « Lun - Sam » sans heures | **[heures d'ouverture]** |
| Contact → Adresse | « Genly, Belgique » | 7 rue des Corvées, 7040 Genly (adresse de la page Facebook) — si l'atelier reçoit du public |

---

## 1. Section FAQ (à ajouter sur l'accueil, avant le pied de page)

Titre de section (H2) : **Questions fréquentes**
Chaque question en **H3**, la réponse en paragraphe juste dessous.

### Où acheter des bijoux artisanaux uniques à Genly ?

Chez Moni'attitude, atelier-boutique à Genly, en Belgique. Chaque bijou y est créé à la main, en pièce unique, avec des pierres semi-précieuses et de la résine UV. La boutique est ouverte du lundi au samedi, **[de __ h à __ h]**. Vous pouvez aussi écrire à info@moniattitude.com ou appeler le +32 492 77 75 64.

### Peut-on créer son propre bijou lors d'un atelier ?

Oui. Moni'attitude organise à Genly des ateliers de création de bijoux. Vous choisissez vos pierres et vos matières, puis vous réalisez votre bijou, accompagné pas à pas, et vous repartez avec votre propre talisman du quotidien. Durée : **[__ h]**. Prix : **[__ €]**. Réservation par téléphone au +32 492 77 75 64 ou à info@moniattitude.com.

### Quelles matières utilisez-vous pour vos bijoux ?

Nos bijoux associent des pierres semi-précieuses, choisies pour leur couleur et leur symbolique, et de la résine UV, qui permet d'inclure fleurs, couleurs ou petits éléments dans une pièce légère et résistante. **[Pierres les plus utilisées : __. Métal des apprêts : __ (acier inoxydable, argent 925…).]** Chaque création est unique.

### Comment offrir un bijou ou un atelier en cadeau ?

Moni'attitude propose des bons cadeaux, valables **[pour un bijou de la boutique et/ou pour un atelier de création]**. Montants : **[__ €]**. Validité : **[__ mois]**. Commandez-les en boutique à Genly, par e-mail à info@moniattitude.com ou par téléphone au +32 492 77 75 64. C'est un cadeau personnel, fait main en Belgique.

### Peut-on essayer un bijou avant de l'acheter ?

En boutique, bien sûr. À distance, les créations Moni'attitude sont aussi dans l'application iPhone « Écrin : Essayage Virtuel IA » : elle montre le bijou porté sur votre propre photo, grâce à un essayage virtuel par intelligence artificielle. Pratique pour choisir une boucle d'oreille ou un collier avant de passer à l'atelier. Lien : https://apps.apple.com/app/id6760768389

### Comment choisir un bijou artisanal belge fait main ?

Regardez d'abord les matières : nature des pierres, type de métal, finition. Un bijou fait main présente de légères variations qui en font une pièce unique. Demandez à l'artisan d'où viennent les pierres et comment entretenir la résine. Enfin, choisissez une pièce qui a du sens pour vous : couleur, symbole, occasion.

---

## 2. Données structurées (Hostinger → Plus → Intégrations → Code personnalisé)

Le bloc `WebSite` d'origine reste : `JewelryStore` décrit la boutique, pas le site.
Le texte du bloc FAQ doit rester **identique** aux réponses affichées sur la page.

### 2a. La boutique — **publié le 21/12/2026**

C'est le contenu exact du champ Code personnalisé (sur une ligne, dans
`<script type="application/ld+json">` … `</script>`). Adresse et réseaux viennent
de la page Facebook de la boutique et des comptes donnés par l'équipe.

```json
{
  "@context": "https://schema.org",
  "@type": "JewelryStore",
  "name": "Moni'attitude",
  "url": "https://moniattitude.com",
  "description": "Atelier-boutique de bijoux artisanaux uniques faits main à Genly (Belgique) : pierres semi-précieuses, résine UV, ateliers de création de bijoux et bons cadeaux.",
  "email": "info@moniattitude.com",
  "telephone": "+32 492 77 75 64",
  "address": {
    "@type": "PostalAddress",
    "streetAddress": "7 rue des Corvées",
    "addressLocality": "Genly",
    "postalCode": "7040",
    "addressRegion": "Hainaut",
    "addressCountry": "BE"
  },
  "areaServed": "Belgique",
  "sameAs": [
    "https://www.facebook.com/profile.php?id=100071337460239",
    "https://www.instagram.com/moniattitude.bijouxcreatifs/",
    "https://www.tiktok.com/@niams007"
  ],
  "makesOffer": [
    {
      "@type": "Offer",
      "itemOffered": {
        "@type": "Service",
        "name": "Atelier de création de bijoux",
        "url": "https://moniattitude.com/ateliers-de-creation-de-bijoux"
      }
    }
  ]
}
```

À ajouter au premier niveau quand les horaires sont connus (sinon ne rien mettre — une valeur fausse fait plus de tort qu'une absence) :

```json
"openingHoursSpecification": [{
  "@type": "OpeningHoursSpecification",
  "dayOfWeek": ["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"],
  "opens": "[10:00]", "closes": "[18:00]"
}]
```

### 2b. La FAQ — **pas encore publiée** (crochets à compléter)

Reprendre ici le texte final de chaque réponse (section 1), crochets remplacés.

```json
{
  "@context": "https://schema.org",
  "@type": "FAQPage",
  "mainEntity": [
    {
      "@type": "Question",
      "name": "Où acheter des bijoux artisanaux uniques à Genly ?",
      "acceptedAnswer": { "@type": "Answer", "text": "Chez Moni'attitude, atelier-boutique à Genly, en Belgique. Chaque bijou y est créé à la main, en pièce unique, avec des pierres semi-précieuses et de la résine UV. La boutique est ouverte du lundi au samedi, [de __ h à __ h]. Vous pouvez aussi écrire à info@moniattitude.com ou appeler le +32 492 77 75 64." }
    },
    {
      "@type": "Question",
      "name": "Peut-on créer son propre bijou lors d'un atelier ?",
      "acceptedAnswer": { "@type": "Answer", "text": "Oui. Moni'attitude organise à Genly des ateliers de création de bijoux. Vous choisissez vos pierres et vos matières, puis vous réalisez votre bijou, accompagné pas à pas, et vous repartez avec votre propre talisman du quotidien. Durée : [__ h]. Prix : [__ €]. Réservation par téléphone au +32 492 77 75 64 ou à info@moniattitude.com." }
    },
    {
      "@type": "Question",
      "name": "Quelles matières utilisez-vous pour vos bijoux ?",
      "acceptedAnswer": { "@type": "Answer", "text": "Nos bijoux associent des pierres semi-précieuses, choisies pour leur couleur et leur symbolique, et de la résine UV, qui permet d'inclure fleurs, couleurs ou petits éléments dans une pièce légère et résistante. [Pierres les plus utilisées : __. Métal des apprêts : __.] Chaque création est unique." }
    },
    {
      "@type": "Question",
      "name": "Comment offrir un bijou ou un atelier en cadeau ?",
      "acceptedAnswer": { "@type": "Answer", "text": "Moni'attitude propose des bons cadeaux, valables [pour un bijou de la boutique et/ou pour un atelier de création]. Montants : [__ €]. Validité : [__ mois]. Commandez-les en boutique à Genly, par e-mail à info@moniattitude.com ou par téléphone au +32 492 77 75 64. C'est un cadeau personnel, fait main en Belgique." }
    },
    {
      "@type": "Question",
      "name": "Peut-on essayer un bijou avant de l'acheter ?",
      "acceptedAnswer": { "@type": "Answer", "text": "En boutique, bien sûr. À distance, les créations Moni'attitude sont aussi dans l'application iPhone « Écrin : Essayage Virtuel IA » : elle montre le bijou porté sur votre propre photo, grâce à un essayage virtuel par intelligence artificielle. Pratique pour choisir une boucle d'oreille ou un collier avant de passer à l'atelier." }
    },
    {
      "@type": "Question",
      "name": "Comment choisir un bijou artisanal belge fait main ?",
      "acceptedAnswer": { "@type": "Answer", "text": "Regardez d'abord les matières : nature des pierres, type de métal, finition. Un bijou fait main présente de légères variations qui en font une pièce unique. Demandez à l'artisan d'où viennent les pierres et comment entretenir la résine. Enfin, choisissez une pièce qui a du sens pour vous : couleur, symbole, occasion." }
    }
  ]
}
```

Dans Hostinger, chaque bloc s'entoure de :
`<script type="application/ld+json">` … `</script>`

Après publication : tester l'accueil sur https://search.google.com/test/rich-results

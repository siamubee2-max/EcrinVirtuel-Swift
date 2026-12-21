# moniattitude.com — FAQ et données structurées à coller dans Hostinger

Rédigé le 21/12/2026 à partir du site en ligne (accueil, ateliers, contact, boutique).
Tout ce qui est entre **[crochets]** n'est pas sur le site : à compléter ou retirer avant publication.
Ne publier aucune phrase dont l'information n'est pas vraie.

---

## 0. Corrections rapides (éditeur Hostinger)

| Où | Aujourd'hui | À mettre |
|---|---|---|
| Accueil → Paramètres SEO → description | 219 caractères, coupée dans Google | « Bijoux artisanaux uniques faits main à Genly (Belgique) : pierres semi-précieuses, résine UV, ateliers pour créer votre bijou et bons cadeaux. » (≈ 140 car.) |
| Accueil → bloc « Moni'attitude » du footer | 2ᵉ H1 | passer ce texte en paragraphe ou en H2 |
| Accueil → H1 du haut | « Moni'attitude » | « Bijoux artisanaux faits main à Genly » (le nom reste dans le logo et le titre) |
| Lien « Bons Cadeaux » → `/bon-cadeau` | **page 404** | recréer la page ou pointer le lien vers Contact |
| Icônes réseaux du pied de page | pointent vers `facebook.com`, `instagram.com`, `tiktok.com` (accueil des réseaux, pas les comptes) | mettre les URL des vrais comptes, ou retirer les icônes |
| Contact → Horaires | « Lun - Sam » sans heures | **[heures d'ouverture]** |
| Contact → Adresse | « Genly, Belgique » | **[rue et numéro]**, 7040 Genly (Quévy) — si l'atelier reçoit du public |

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

## 2. Données structurées (Hostinger → Paramètres du site → Intégrations → code personnalisé dans `<head>`)

Deux blocs à coller tels quels, **après** avoir complété les crochets ci-dessus.
Le bloc `WebSite` actuel peut rester : celui-ci décrit la boutique, pas le site.
Le texte du bloc FAQ doit rester **identique** aux réponses affichées sur la page.

### 2a. La boutique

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
    "addressLocality": "Genly",
    "postalCode": "7040",
    "addressRegion": "Hainaut",
    "addressCountry": "BE"
  },
  "areaServed": "Belgique",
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

À ajouter dans ce bloc quand l'info existe (sinon ne rien mettre — une valeur fausse fait plus de tort qu'une absence) :

```json
"streetAddress": "[rue et numéro]",
"openingHoursSpecification": [{
  "@type": "OpeningHoursSpecification",
  "dayOfWeek": ["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"],
  "opens": "[10:00]", "closes": "[18:00]"
}],
"sameAs": ["[https://www.instagram.com/compte]", "[https://www.facebook.com/page]", "[https://www.tiktok.com/@compte]"]
```

(`streetAddress` va dans `address` ; les deux autres au premier niveau.)

### 2b. La FAQ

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

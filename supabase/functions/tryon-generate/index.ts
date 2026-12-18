// Supabase Edge Function — génération d'image avec cascade 3 niveaux
//
// Fournisseurs dans l'ordre de tentative (UN appel chacun, budget de temps propre) :
//   1. fal.ai  (Nano Banana 2, ou Nano Banana Pro en premium) — primaire
//   2. Google Gemini 3.1 Flash Image (Nano Banana 2 direct)    — secours n°1
//   3. OpenAI GPT Image                                         — secours n°2
//
// La clé API n'est JAMAIS exposée côté client iOS.
//
// Nommage fal (piégeux, vérifié fal.ai/models) :
//   fal-ai/nano-banana-2/edit             = Nano Banana 2  (identité, 9:16 natif)
//   fal-ai/gemini-3-pro-image-preview/edit = Nano Banana Pro (Gemini 3 Pro Image)

import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from "https://esm.sh/@supabase/supabase-js@2"

const FAL_API_KEY               = Deno.env.get("FAL_API_KEY")!
const FAL_QUEUE_URL             = "https://queue.fal.run"
const SUPABASE_URL              = Deno.env.get("SUPABASE_URL")!
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
const SUPABASE_ANON_KEY         = Deno.env.get("SUPABASE_ANON_KEY")!
const GOOGLE_API_KEY            = Deno.env.get("GOOGLE_API_KEY")   // optionnel — sauvetage
const OPENAI_API_KEY            = Deno.env.get("OPENAI_API_KEY")   // optionnel — dernier recours

// ── M4 App Attest (porté depuis la branche audit-007) ────────────────────────
// APP_ATTEST_MODE: "off" | "log" | "enforce"  (default "off" — aucun overhead)
// INTERNAL_FN_KEY: secret partagé transmis à verify-attestation (optionnel)
const APP_ATTEST_MODE  = Deno.env.get("APP_ATTEST_MODE") ?? "off"
const INTERNAL_FN_KEY  = Deno.env.get("INTERNAL_FN_KEY") ?? ""
const VERIFY_ATTEST_URL = Deno.env.get("VERIFY_ATTEST_URL") ??
  `${SUPABASE_URL}/functions/v1/verify-attestation`

// CORS : restreint au domaine de l'app web et au Studio Supabase.
// Les clients iOS natifs n'appliquent pas CORS — ce header protège les appels browser.
const CORS = {
  "Access-Control-Allow-Origin": "https://ecrin.app",
  "Access-Control-Allow-Headers": "authorization, content-type",
}

const STORAGE_BUCKET         = "tryon-temp"
const MAX_PROMPT_CHARS       = 4_000
const MAX_IMAGE_BASE64_CHARS = 6 * 1024 * 1024   // ~4.5 MB binaire
const POLL_INTERVAL_MS       = 2_000
// Échéance GLOBALE de la cascade, tous fournisseurs confondus. Le runtime Edge
// tue la fonction vers 150 s : il faut finir AVANT pour rendre le crédit,
// écrire la télémétrie et répondre (≈ 2 s). Le client iOS attend 180 s : il
// n'abandonne jamais avant le serveur.
const CASCADE_DEADLINE_MS    = 125_000
// Budget par fournisseur (plafonné par l'échéance globale). Mesures réelles
// (generation_costs, sept.–nov. 2026) : fal NB2 14–30 s ; NB Pro ≤ 40 s.
//   fal    → 50 s
//   Gemini → 30 s
//   OpenAI → le reste (≥ 45 s si les deux premiers ont épuisé leur budget)
const FAL_BUDGET_MS          = 50_000
const GEMINI_BUDGET_MS       = 30_000
const MIN_ATTEMPT_MS         = 15_000
// Garde pour chaque requête HTTP isolée (soumission fal, statut, résultat).
const HTTP_STEP_TIMEOUT_MS   = 15_000
// Bucket `tryon-temp` PRIVÉ → URL signée courte pour fal.ai (couvre FAL_BUDGET_MS).
const SIGNED_URL_TTL_SECONDS = 300

// Modèles des secours directs, surchargeables sans redéploiement de code
// (secrets GEMINI_IMAGE_MODEL / OPENAI_IMAGE_MODEL). Au 01/11/2026,
// /v1/images/edits refuse « gpt-image-1 » (« does not exist ») alors que la
// clé liste gpt-image-2 : vérifiable via la fonction tryon-health.
const GEMINI_IMAGE_MODEL = Deno.env.get("GEMINI_IMAGE_MODEL") ?? "gemini-3.1-flash-image-preview"
const OPENAI_IMAGE_MODEL = Deno.env.get("OPENAI_IMAGE_MODEL") ?? "gpt-image-2"

// Diagnostic : avec l'en-tête x-tryon-debug égal à ce secret, on peut forcer le
// premier fournisseur (x-tryon-force-provider: gemini | openai) et recevoir le
// détail des erreurs. Sans le secret, ces en-têtes sont ignorés. Ne contourne
// jamais le quota.
const TRYON_DEBUG_TOKEN = Deno.env.get("TRYON_DEBUG_TOKEN") ?? ""

// Message montré par les builds iOS ≤ 10025, qui affichent `error` tel quel
// derrière « Serveur : ». Les builds ≥ 10026 lisent `code`.
const USER_MSG_UNAVAILABLE =
  "L'essayage est momentanément indisponible. Aucun crédit n'a été débité : réessayez dans quelques minutes."

// ── En-têtes plateforme fal.ai (fal.ai/docs/documentation/model-apis/common-parameters)
//   X-Fal-Store-IO: "0"                    → fal ne stocke pas les payloads JSON
//                                            (défaut : conservation 30 jours).
//   X-Fal-Object-Lifecycle-Preference      → expiration des fichiers CDN produits
//                                            + ACL initiale ("forbid" = 403 pour
//                                            les tiers ; le propriétaire de la clé
//                                            garde l'accès).
const FAL_PRIVACY_HEADERS: Record<string, string> = {
  "X-Fal-Store-IO": "0",
  "X-Fal-Object-Lifecycle-Preference": JSON.stringify({
    expiration_duration_seconds: SIGNED_URL_TTL_SECONDS,
    initial_acl: { default: "forbid" },
  }),
}

// Comptes fondateur — pas de décompte quota (aligné iOS UnlimitedAccess.swift)
const UNLIMITED_EMAILS = new Set([
  "siamubee2@gmail.com",
  "monia.valenza@gmail.com",
  "chrweber@skynet.be",
])

function isUnlimitedEmail(email: string | undefined): boolean {
  return !!email && UNLIMITED_EMAILS.has(email.toLowerCase())
}

// ─── Mapping tiers iOS → modèles fal.ai ──────────────────────────────────────

interface FalModel {
  id:      string    // endpoint fal (ex: fal-ai/nano-banana-2/edit)
  input:   "image_urls" | "image_url"
  costUSD: number
}

const NANO_BANANA_2: FalModel = { id: "fal-ai/nano-banana-2/edit",              input: "image_urls", costUSD: 0.030 }
const NANO_BANANA_PRO: FalModel = { id: "fal-ai/gemini-3-pro-image-preview/edit", input: "image_urls", costUSD: 0.100 }

const FAL_MODELS: Record<string, FalModel> = {
  preview:  NANO_BANANA_2,
  standard: NANO_BANANA_2,
  premium:  NANO_BANANA_PRO,
}

// ── Cascade : UN appel par FOURNISSEUR, jamais deux chez le même ─────────────
// Avant (v20) : MAX_BILLED_ATTEMPTS = 2 était consommé par NB2 puis NB Pro,
// tous deux chez fal. Quand le COMPTE fal tombait (solde, clé), les deux
// échouaient en 0,6 s et Gemini/OpenAI n'étaient jamais essayés — 17 échecs
// d'affilée le 10/10/2026. Désormais : fal → Gemini direct → OpenAI, chacun
// une fois, avec un budget de temps propre. Coût max d'un crédit : 0,03 + 0,039
// + 0,04 ≈ 0,11 $ (standard) — seulement quand les deux premiers échouent.
//
// ⚠️ Coûts Google/OpenAI = ESTIMATIONS ; la colonne `provider` de
// generation_costs permet de recalculer a posteriori.
const GEMINI_COST_USD = 0.039
const OPENAI_COST_USD = 0.040

// ─── Main handler ──────────────────────────────────────────────────────────────

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: CORS })
  }

  // ── JWT Supabase obligatoire ──────────────────────────────────────────────
  const authHeader = req.headers.get("Authorization")
  if (!authHeader?.startsWith("Bearer ")) {
    return jsonError("unauthorized", 401)
  }

  const userClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    global: { headers: { Authorization: authHeader } }
  })

  const { data: { user }, error: authError } = await userClient.auth.getUser()
  if (authError || !user) return jsonError("unauthorized", 401)

  const userId      = user.id
  const adminClient = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)

  // Signe un objet du bucket privé `tryon-temp` pour que fal.ai puisse le lire.
  // `null` si la signature échoue → la cascade bascule sur les APIs directes.
  const signTempUrl = async (path: string): Promise<string | null> => {
    const { data, error } = await adminClient.storage
      .from(STORAGE_BUCKET)
      .createSignedUrl(path, SIGNED_URL_TTL_SECONDS)
    if (error || !data?.signedUrl) {
      console.warn(`Signed URL failed for ${path}:`, error)
      return null
    }
    return data.signedUrl
  }

  // Débit effectué ? Sert au remboursement si une exception imprévue survient
  // APRÈS consume_credits (base64 invalide, Storage…) : avant, ce chemin
  // gardait le crédit sans livrer d'image.
  let charged = false
  const debug = TRYON_DEBUG_TOKEN !== "" && req.headers.get("x-tryon-debug") === TRYON_DEBUG_TOKEN
  const forcedProvider = debug ? (req.headers.get("x-tryon-force-provider") ?? "") : ""

  try {
    let rawBodyText: string | undefined
    let parsedBody: Record<string, unknown> | undefined

    if (APP_ATTEST_MODE !== "off") {
      // Read body as text so we can hash it AND parse it.
      rawBodyText = await req.text()
      try { parsedBody = JSON.parse(rawBodyText) } catch { /* invalid JSON caught below */ }

      // Compute clientDataHash = SHA-256(raw request body bytes).
      const bodyBytes       = new TextEncoder().encode(rawBodyText)
      const hashBuffer      = await crypto.subtle.digest("SHA-256", bodyBytes)
      const clientDataHashB64 = btoa(String.fromCharCode(...new Uint8Array(hashBuffer)))

      const keyId      = req.headers.get("x-attest-keyid")
      const attestObj  = req.headers.get("x-attest-object")    // base64 CBOR, first call
      const assertionH = req.headers.get("x-attest-assertion") // base64 CBOR, subsequent

      if (keyId && (attestObj || assertionH)) {
        // Attempt attestation verification — wrapped in total try/catch so
        // any bug here can NEVER crash the main generation flow.
        try {
          const verifyBody = JSON.stringify({
            keyId,
            ...(attestObj  ? { attestation: attestObj   } : {}),
            ...(assertionH ? { assertion:   assertionH  } : {}),
            clientDataHashB64,
          })

          const verifyHeaders: Record<string, string> = {
            "Content-Type":  "application/json",
            // Forward service role key so verify-attestation can write to device_attest.
            "Authorization": `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
          }
          if (INTERNAL_FN_KEY) verifyHeaders["x-internal-key"] = INTERNAL_FN_KEY

          const verifyRes = await fetch(VERIFY_ATTEST_URL, {
            method:  "POST",
            headers: verifyHeaders,
            body:    verifyBody,
            // Short timeout — never let attestation stall generation beyond 3 s.
            signal:  AbortSignal.timeout(3_000),
          })

          const verifyJson = await verifyRes.json().catch(() => ({ ok: false, reason: "json_parse" }))
          const attestOk   = verifyJson?.ok === true

          if (attestOk) {
            // Fire-and-forget log (same pattern as moderation logging).
            adminClient.from("monitoring_events").insert({
              event_type:    "attestation_ok",
              user_id:       userId,
              error_domain:  "app_attest",
              error_message: `keyId=${keyId} mode=${APP_ATTEST_MODE}`,
              platform:      "edge",
            }).then(() => {}, () => {})  // builder Postgrest : PromiseLike, sans .catch
          } else {
            const reason = verifyJson?.reason ?? `http_${verifyRes.status}`
            adminClient.from("monitoring_events").insert({
              event_type:    "attestation_fail",
              user_id:       userId,
              error_domain:  "app_attest",
              error_message: `keyId=${keyId} reason=${reason} mode=${APP_ATTEST_MODE}`.slice(0, 500),
              platform:      "edge",
            }).then(() => {}, () => {})  // builder Postgrest : PromiseLike, sans .catch

            if (APP_ATTEST_MODE === "enforce") {
              return jsonError("attestation_required", 401)
            }
            // In "log" mode: fall through, allow generation.
          }
        } catch (attestErr) {
          // Network error, timeout, or any other failure — never block generation.
          console.warn("[tryon-generate] App Attest check error (non-blocking):", attestErr)
          if (APP_ATTEST_MODE === "enforce") {
            // In enforce mode even a network error blocks (fail-closed).
            return jsonError("attestation_required", 401)
          }
        }
      } else if (APP_ATTEST_MODE === "enforce") {
        // enforce requires attest headers; missing → reject.
        return jsonError("attestation_required", 401)
      }
    }
    // ── end App Attest hook ─────────────────────────────────────────────────

    // Si le hook App Attest est actif, le corps a déjà été lu et parsé.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const bodyJson: any = parsedBody ?? await req.json()
    const {
      imageBase64,
      prompt,
      model = "standard",
      aspectRatio: aspectRatioRaw,
      referenceImageBase64,
    } = bodyJson

    // Validation AVANT tout traitement
    if (!imageBase64 || !prompt)  return jsonError("imageBase64 and prompt required", 400)
    if (typeof prompt !== "string" || prompt.length > MAX_PROMPT_CHARS)
      return jsonError("prompt too long", 400)
    if (typeof imageBase64 !== "string" || imageBase64.length > MAX_IMAGE_BASE64_CHARS)
      return jsonError("image too large", 400)

    const aspectRatio = normalizeAspectRatio(aspectRatioRaw)
    const generationPrompt = withTryOnFramingPrompt(prompt, aspectRatio)

    // ── Quota — opération atomique (sauf comptes fondateur illimités) ─────────
    if (!isUnlimitedEmail(user.email)) {
      const { error: consumeError } = await adminClient.rpc("consume_credits", {
        p_user_id: userId,
        p_cost:    1,
      })

      if (consumeError) {
        if (consumeError.message?.includes("QUOTA_EXCEEDED")) {
          return jsonError("quota_exceeded", 429)
        }
        console.error("consume_credits DB error:", consumeError)
        return jsonError(USER_MSG_UNAVAILABLE, 503, "service_unavailable")
      }
      charged = true
    }

    // ── Upload Storage pour fal.ai (besoin d'une URL fetchable) ─────────────
    // Le bucket est PRIVÉ depuis la migration 010 : getPublicUrl y renvoie une
    // URL qui répond 400/404, donc fal.ai échouait à chaque appel et la cascade
    // retombait systématiquement sur Gemini. On signe l'URL (TTL court).
    const falConfig  = FAL_MODELS[model] ?? FAL_MODELS.standard
    const imageBytes = base64ToBytes(imageBase64)
    const stamp      = Date.now()
    const tempPath   = `${userId}/${stamp}.jpg`

    // Chemins RÉELLEMENT écrits dans le bucket, nettoyés quoi qu'il arrive.
    // L'ancien remove() vivait dans le bloc `if (signedUrl)` : si la signature
    // échouait APRÈS l'upload, la photo de visage restait dans tryon-temp pour
    // toujours — aucune purge nulle part (rétention indéfinie, enjeu RGPD).
    const uploadedPaths: string[] = []

    const { error: uploadError } = await adminClient.storage
      .from(STORAGE_BUCKET)
      .upload(tempPath, imageBytes, { contentType: "image/jpeg", upsert: true })
    if (!uploadError) uploadedPaths.push(tempPath)

    if (uploadError) {
      console.warn("Storage upload failed — fal.ai unavailable, using direct APIs:", uploadError)
    }

    const signedUrl = uploadError ? null : await signTempUrl(tempPath)

    // Photo produit du bijou/vêtement sélectionné — SANS elle le modèle invente
    // un bijou différent à chaque génération. Transmise comme 2e image de
    // référence aux modèles multi-images (Nano Banana 2 / Pro, Gemini).
    let refUrl: string | null = null
    let refPath: string | null = null
    const hasValidRef = typeof referenceImageBase64 === "string"
      && referenceImageBase64.length > 0
      && referenceImageBase64.length <= MAX_IMAGE_BASE64_CHARS
    if (hasValidRef && !uploadError) {
      refPath = `${userId}/${stamp}-ref.jpg`
      const { error: refUploadError } = await adminClient.storage
        .from(STORAGE_BUCKET)
        .upload(refPath, base64ToBytes(referenceImageBase64), { contentType: "image/jpeg", upsert: true })
      if (refUploadError) {
        console.warn("Reference upload failed — generating without product reference:", refUploadError)
        refPath = null
      } else {
        // Enregistré AVANT tout `refPath = null` : une signature ratée remettait
        // le chemin à null et le fichier échappait au nettoyage.
        uploadedPaths.push(refPath)
        refUrl = await signTempUrl(refPath)
        if (!refUrl) refPath = null
      }
    }

    // Consignes « produit = 2e image ». Pour fal, valables seulement si l'URL
    // signée de la référence existe ; pour Gemini/OpenAI (octets envoyés en
    // direct), dès qu'une référence valide est fournie.
    const promptWithProductRef = `${generationPrompt}\n\nPRODUCT REFERENCE - IDENTITY IS THE HARD CONSTRAINT: the item to add is EXACTLY the product shown in the SECOND image. Reproduce its design, silhouette, length, proportions, materials, finish, stones and colors, including any asymmetry between the two pieces of a pair. Never substitute, simplify, shorten, split or invent a different piece. If any other instruction cannot be satisfied at the same time as this one, break that other instruction - never this one. A faithful product rendered imperfectly is a success; a well-composed image showing different jewelry is a total failure.\n\nIGNORE THE REFERENCE FRAMING: the second image is a macro shot taken a few centimeters from the lens, so the object fills the frame. It may also show a display card, an easel, a stand, packaging or a QR code - reproduce ONLY the jewelry itself, never its support. Its apparent size there carries NO information about its real size. Never scale the piece to match how big it looks in that image.\n\nSCALE BRIDGE - MEASURE, DO NOT GUESS: real jewelry is built from thin metal. In the reference, the post, ear wire, hoop wire, clasp or chain link is about 1 mm thick in reality; take that as your unit, read every other dimension of the product as a multiple of it, and keep those multiples exactly. Then place the piece on the person using the body as the ruler: an adult ear is about 6 cm tall, an earlobe about 1.5 cm, an eye about 3 cm wide, a finger about 1.8 cm wide, a wrist about 16 cm around. If the piece shows no thin metal, use the earlobe as the ruler instead.\n\nTHE RESULT OF THAT MEASUREMENT IS ALWAYS CORRECT: a stud stays a tiny point of light on the lobe, smaller than the iris. A wide hoop stays wide. A long drop earring stays long and hangs below the jawline onto the neck - expected, not an error. No outside rule caps or floors the size; the only wrong size is one that disagrees with the reference's own proportions. Scale the object as one rigid unit - never stretch, thin, crop or truncate one part relative to another.\n\nREMOVE WHAT IS ALREADY WORN: if the person in the first photo already wears jewelry on the same spot (earrings, studs, hoops, a necklace, a ring), remove it completely and leave bare skin before placing the product. The final image must show the product and nothing else.\n\nPLACE IT LIKE A REAL OBJECT: attached where the real piece attaches (through the earlobe, on its chain in the hollow of the neck, around the finger), hanging straight down under gravity with the weight and drape of its actual material, lit by the scene's own light, with a soft contact shadow on the skin and correct occlusion by hair and ear. If the piece at its true size does not fit the crop, widen the framing. Change the framing, never the jewel.`
    const promptWithRef = refUrl ? promptWithProductRef : generationPrompt
    const directPrompt  = hasValidRef ? promptWithProductRef : generationPrompt

    // ── Cascade de fournisseurs : fal → Gemini → OpenAI, une fois chacun ─────
    let resultBase64: string | null = null
    let provider = ""
    const errors: string[] = []

    // Coût RÉEL : un appel exécuté compte comme facturé même s'il échoue
    // (hypothèse pessimiste, assumée).
    const costT0 = Date.now()
    const deadline = costT0 + CASCADE_DEADLINE_MS
    const remaining = () => deadline - Date.now()
    let costAttempts = 0
    let costUSD = 0

    type Step = { name: string, enabled: boolean, cost: number, run: (until: number) => Promise<string> }
    const steps: Step[] = [
      {
        name: falConfig.id,
        enabled: Boolean(signedUrl) && Boolean(FAL_API_KEY),
        cost: falConfig.costUSD,
        run: (until) => generateWithFal(falConfig, signedUrl!, refUrl, promptWithRef, aspectRatio, until),
      },
      {
        name: `gemini:${GEMINI_IMAGE_MODEL}`,
        enabled: Boolean(GOOGLE_API_KEY),
        cost: GEMINI_COST_USD,
        run: (until) => generateWithGemini(imageBase64, directPrompt, aspectRatio,
          hasValidRef ? referenceImageBase64 : null, until),
      },
      {
        name: `openai:${OPENAI_IMAGE_MODEL}`,
        enabled: Boolean(OPENAI_API_KEY),
        cost: OPENAI_COST_USD,
        run: (until) => generateWithOpenAI(imageBase64, hasValidRef ? referenceImageBase64 : null,
          directPrompt, until),
      },
    ]
    // Diagnostic uniquement (secret requis) : faire partir la cascade plus loin.
    if (forcedProvider === "gemini") steps.splice(0, 1)
    if (forcedProvider === "openai") steps.splice(0, 2)

    const budgets: Record<number, number> = { 0: FAL_BUDGET_MS, 1: GEMINI_BUDGET_MS }
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i]
      if (!step.enabled) { errors.push(`${step.name}: skipped (not configured)`); continue }
      const left = remaining()
      if (left < MIN_ATTEMPT_MS) { errors.push(`${step.name}: skipped (no time left)`); break }
      const isLast = steps.slice(i + 1).every((s) => !s.enabled)
      const budget = isLast ? left : Math.min(budgets[i] ?? left, left - MIN_ATTEMPT_MS)
      const until = Date.now() + Math.max(budget, MIN_ATTEMPT_MS)
      costAttempts += 1
      costUSD += step.cost
      const t0 = Date.now()
      try {
        resultBase64 = await step.run(Math.min(until, deadline))
        provider = step.name.startsWith("gemini:") ? "gemini-3.1-flash-image"
          : step.name.startsWith("openai:") ? `openai-${OPENAI_IMAGE_MODEL}`
          : step.name
        if (errors.length) console.warn(`[tryon-generate] fell back to ${step.name}. Previous: ${errors.join(" | ")}`)
        break
      } catch (err) {
        errors.push(`${step.name} (${Date.now() - t0} ms): ${String(err).slice(0, 300)}`)
        console.warn(`[tryon-generate] ${step.name} failed:`, err)
      }
    }

    // Nettoyage Storage — INCONDITIONNEL et ATTENDU : en fire-and-forget le
    // runtime pouvait s'arrêter après la réponse et laisser des photos de
    // visage dans tryon-temp (4 orphelins trouvés le 01/11/2026).
    if (uploadedPaths.length > 0) {
      try {
        const res = await adminClient.storage.from(STORAGE_BUCKET).remove(uploadedPaths)
        if (res?.error) console.error(`[tryon-generate] Storage cleanup failed (orphaned: ${uploadedPaths.join(",")}):`, res.error)
      } catch (cleanupErr) {
        console.error(`[tryon-generate] Storage cleanup threw (orphaned: ${uploadedPaths.join(",")}):`, cleanupErr)
      }
    }

    // Télémétrie du coût réel — une ligne par génération, succès OU échec.
    // Attendue (courte) pour ne pas être coupée par la fin de la requête ;
    // une erreur ici n'empêche jamais la réponse.
    try {
      const res = await adminClient.from("generation_costs").insert({
        user_id:     userId,
        tier:        model ?? "standard",
        provider:    provider || "none",
        attempts:    costAttempts,
        cost_usd:    Number(costUSD.toFixed(5)),
        duration_ms: Date.now() - costT0,
        success:     Boolean(resultBase64),
      })
      if (res?.error) console.error("[tryon-generate] cost telemetry failed:", res.error)
    } catch (telemetryErr) {
      console.error("[tryon-generate] cost telemetry threw:", telemetryErr)
    }

    if (!resultBase64) {
      // Rendre le crédit : débité en amont comme garde atomique du quota, mais
      // aucune image livrée.
      await refundIfCharged()
      console.error("[tryon-generate] All providers failed:", errors)
      return jsonError(USER_MSG_UNAVAILABLE, 503, "providers_unavailable", debug ? errors : undefined)
    }

    return new Response(JSON.stringify({ result: resultBase64, provider }), {
      status: 200,
      headers: { "Content-Type": "application/json", ...CORS }
    })

  } catch (e) {
    // Exception imprévue (JSON invalide, base64 corrompu, Storage…). Si le
    // crédit a déjà été pris, on le rend avant de répondre.
    await refundIfCharged()
    console.error("[tryon-generate] Unhandled error:", e)
    return jsonError(USER_MSG_UNAVAILABLE, 500, "internal_error")
  }

  async function refundIfCharged(): Promise<void> {
    if (!charged) return
    charged = false
    const { error: refundError } = await adminClient.rpc("refund_credit", {
      p_user_id: userId,
      p_amount:  1,
    })
    if (refundError) {
      // Un crédit perdu pour quelqu'un : tracé, jamais masqué.
      console.error(`[tryon-generate] REFUND FAILED for ${userId}:`, refundError)
    }
  }
})

// ─── fal.ai : file d'attente + polling ───────────────────────────────────────

// Format 9:16 (story vertical mobile) — match le ratio des cellules d'affichage
// dans l'app et fournit une image full-body native (head-to-toe).
const TRYON_ASPECT_RATIO = "9:16"

function normalizeAspectRatio(raw: unknown): string {
  if (typeof raw === "string") {
    const trimmed = raw.trim()
    if (/^\d+:\d+$/.test(trimmed)) return trimmed
  }
  return TRYON_ASPECT_RATIO
}

function withTryOnFramingPrompt(prompt: string, aspectRatio: string): string {
  // NE JAMAIS forcer le corps entier : sur un essayage bijou en gros plan,
  // "full-body head-to-toe" faisait dézoomer le modèle (silhouette en robe
  // au lieu du portrait 3/4 demandé). Le cadrage suit la photo d'entrée et
  // les instructions de pose du prompt client.
  return `${prompt}\n\nOUTPUT FRAMING: Vertical ${aspectRatio} portrait (mobile story). Keep the same framing and camera distance as the input photo: a close-up stays a close-up, a full-body shot stays full-body. Never zoom out wider than the input photo. Follow the pose instructions above exactly. Do not output a square 1:1 crop.`
}

/// Erreur de COMPTE fal (clé refusée, solde épuisé, accès bloqué) : inutile
/// d'insister chez fal, on passe tout de suite au fournisseur suivant.
function isFalAccountError(status: number): boolean {
  return status === 401 || status === 402 || status === 403
}

async function fetchStep(url: string, init: RequestInit, until: number): Promise<Response> {
  const ms = Math.max(1_000, Math.min(HTTP_STEP_TIMEOUT_MS, until - Date.now()))
  return await fetch(url, { ...init, signal: AbortSignal.timeout(ms) })
}

async function generateWithFal(
  cfg: FalModel,
  imageUrl: string,
  refUrl: string | null,
  prompt: string,
  aspectRatio: string,
  until: number,
): Promise<string> {
  // Schéma d'entrée (vérifié fal.ai/models/*/api) :
  //   nano-banana-2/edit & gemini-3-pro-image-preview/edit → image_urls: [..]
  // Multi-images : [photo personne, photo produit] — le prompt désigne la 2e
  // image comme référence produit.
  const input: Record<string, unknown> = {
    prompt,
    aspect_ratio:  aspectRatio,
    output_format: "jpeg",
    num_images:    1,
  }
  if (cfg.input === "image_urls") input.image_urls = refUrl ? [imageUrl, refUrl] : [imageUrl]
  else                            input.image_url  = imageUrl

  const submitRes = await fetchStep(`${FAL_QUEUE_URL}/${cfg.id}`, {
    method: "POST",
    headers: {
      "Authorization": `Key ${FAL_API_KEY}`,
      "Content-Type":  "application/json",
      ...FAL_PRIVACY_HEADERS,
    },
    body: JSON.stringify(input),
  }, until)
  if (!submitRes.ok) {
    const err = await submitRes.text().catch(() => "")
    const kind = isFalAccountError(submitRes.status) ? "fal ACCOUNT error" : "fal submit"
    throw new Error(`${kind} HTTP ${submitRes.status}: ${err.slice(0, 300)}`)
  }
  const submitted = await submitRes.json()
  const statusUrl:   string | undefined = submitted.status_url
  const responseUrl: string | undefined = submitted.response_url
  const cancelUrl:   string | undefined = submitted.cancel_url
  if (!statusUrl || !responseUrl) throw new Error("fal: no status/response URL in submit response")

  try {
    while (Date.now() + POLL_INTERVAL_MS < until) {
      await sleep(POLL_INTERVAL_MS)

      const statusRes = await fetchStep(statusUrl, {
        headers: { "Authorization": `Key ${FAL_API_KEY}` },
      }, until)
      if (isFalAccountError(statusRes.status)) throw new Error(`fal ACCOUNT error on status HTTP ${statusRes.status}`)
      const status = (await statusRes.json().catch(() => ({}))).status as string | undefined

      if (status === "COMPLETED") {
        const res = await fetchStep(responseUrl, {
          headers: { "Authorization": `Key ${FAL_API_KEY}` },
        }, until + 10_000)
        if (!res.ok) throw new Error(`fal result HTTP ${res.status}`)
        const json = await res.json()
        const outputUrl: string | undefined =
          json.images?.[0]?.url ?? json.image?.url ?? json.output?.[0]?.url
        if (!outputUrl) throw new Error("fal: job done but no image URL in response")

        // ACL initiale "forbid" : repli authentifié si l'appel anonyme est refusé.
        let imgRes = await fetchStep(outputUrl, {}, until + 10_000)
        if (imgRes.status === 403 || imgRes.status === 404) {
          imgRes = await fetchStep(outputUrl, { headers: { "Authorization": `Key ${FAL_API_KEY}` } }, until + 10_000)
        }
        if (!imgRes.ok) throw new Error(`fal: image download failed ${imgRes.status}`)
        return bytesToBase64(new Uint8Array(await imgRes.arrayBuffer()))
      }

      if (status === "FAILED" || status === "ERROR" || status === "CANCELLED") {
        throw new Error(`fal job failed with status: ${status}`)
      }
      // IN_QUEUE / IN_PROGRESS → on continue
    }
    throw new Error(`fal timed out (budget ${Math.round((until - Date.now()) / 1000)} s left)`)
  } catch (e) {
    // Libère la file fal si on abandonne (évite une génération facturée pour rien).
    if (cancelUrl) {
      fetch(cancelUrl, { method: "PUT", headers: { "Authorization": `Key ${FAL_API_KEY}` },
        signal: AbortSignal.timeout(3_000) }).catch(() => {})
    }
    throw e
  }
}

// ─── Google Gemini (Nano Banana 2 direct) : secours n°1 ─────────────────────

async function generateWithGemini(
  imageBase64: string,
  prompt: string,
  aspectRatio: string,
  referenceImageBase64: string | null,
  until: number,
): Promise<string> {
  if (!GOOGLE_API_KEY) throw new Error("GOOGLE_API_KEY not configured")

  // Modèle image dédié + imageConfig.aspectRatio (sinon sortie souvent 1:1).
  // gemini-2.5-flash-image est arrêté depuis le 2 oct 2026.
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_IMAGE_MODEL}:generateContent`,
    {
      method: "POST",
      headers: {
        "Content-Type":   "application/json",
        "x-goog-api-key": GOOGLE_API_KEY,
      },
      body: JSON.stringify({
        contents: [{
          parts: [
            { text: prompt },
            { inlineData: { mimeType: "image/jpeg", data: imageBase64 } },
            ...(referenceImageBase64
              ? [{ inlineData: { mimeType: "image/jpeg", data: referenceImageBase64 } }]
              : []),
          ]
        }],
        generationConfig: {
          responseModalities: ["IMAGE", "TEXT"],
          imageConfig: { aspectRatio },
        },
      }),
      signal: AbortSignal.timeout(Math.max(1_000, until - Date.now())),
    }
  )

  if (!res.ok) {
    const err = await res.text().catch(() => "")
    throw new Error(`Gemini HTTP ${res.status}: ${err.slice(0, 300)}`)
  }

  const json = await res.json()
  const parts: Record<string, unknown>[] = json.candidates?.[0]?.content?.parts ?? []
  const imgPart = parts.find(p =>
    (p.inlineData as Record<string, string> | undefined)?.mimeType?.startsWith("image/")
  )

  if (!imgPart) {
    const reason = json.candidates?.[0]?.finishReason ?? json.promptFeedback?.blockReason ?? "unknown"
    throw new Error(`Gemini: no image part in response (reason: ${reason})`)
  }
  return (imgPart.inlineData as Record<string, string>).data
}

// ─── OpenAI GPT Image : secours n°2 ─────────────────────────────────────────

async function generateWithOpenAI(
  imageBase64: string,
  referenceImageBase64: string | null,
  prompt: string,
  until: number,
): Promise<string> {
  if (!OPENAI_API_KEY) throw new Error("OPENAI_API_KEY not configured")

  const formData = new FormData()
  formData.append("model", OPENAI_IMAGE_MODEL)
  formData.append("prompt", prompt.slice(0, 32_000))
  formData.append("n", "1")
  // Tailles acceptées : 1024x1024, 1024x1536 (portrait), 1536x1024.
  // 1024x1536 = 2:3, le plus proche de 9:16.
  formData.append("size", "1024x1536")
  // Plusieurs images via image[] : 1re = la personne, 2e = le produit.
  formData.append("image[]", new Blob([base64ToBytes(imageBase64)], { type: "image/jpeg" }), "person.jpg")
  if (referenceImageBase64) {
    formData.append("image[]", new Blob([base64ToBytes(referenceImageBase64)], { type: "image/jpeg" }), "product.jpg")
  }

  const res = await fetch("https://api.openai.com/v1/images/edits", {
    method: "POST",
    headers: { "Authorization": `Bearer ${OPENAI_API_KEY}` },
    body: formData,
    signal: AbortSignal.timeout(Math.max(1_000, until - Date.now())),
  })

  if (!res.ok) {
    const err = await res.text().catch(() => "")
    throw new Error(`OpenAI HTTP ${res.status}: ${err.slice(0, 300)}`)
  }

  const json = await res.json()
  const b64 = json.data?.[0]?.b64_json as string | undefined
  if (b64) return b64

  const imgUrl = json.data?.[0]?.url as string | undefined
  if (imgUrl) {
    const imgRes = await fetch(imgUrl, { signal: AbortSignal.timeout(10_000) })
    if (!imgRes.ok) throw new Error(`OpenAI: image download failed ${imgRes.status}`)
    return bytesToBase64(new Uint8Array(await imgRes.arrayBuffer()))
  }

  throw new Error("OpenAI: no image in response")
}

// ─── Utilitaires ─────────────────────────────────────────────────────────────

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64)
  const buf = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i)
  return buf
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = ""
  const chunk = 8192
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(bin)
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

// `error` : lu tel quel par les builds iOS ≤ 10025 (« quota_exceeded » et
// « unauthorized » y sont des mots-clés, tout le reste est affiché).
// `code`  : identifiant stable lu par les builds ≥ 10026.
function jsonError(msg: string, status: number, code: string = msg, details?: string[]): Response {
  return new Response(JSON.stringify(details ? { error: msg, code, details } : { error: msg, code }), {
    status,
    headers: { "Content-Type": "application/json", ...CORS }
  })
}

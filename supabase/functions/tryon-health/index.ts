// Supabase Edge Function — santé des fournisseurs d'essayage, SANS rien générer.
//
// Vérifie que chaque clé est présente et acceptée par son fournisseur via un
// appel de lecture gratuit (métadonnées du modèle). Ne renvoie que des statuts,
// jamais une clé. Utile en surveillance : un fournisseur « down » ici veut dire
// que la cascade de tryon-generate n'a plus ce secours.
//
// JWT requis (verify_jwt) : n'importe quelle session de l'app, anonyme comprise.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts"

const FAL_API_KEY        = Deno.env.get("FAL_API_KEY") ?? ""
const GOOGLE_API_KEY     = Deno.env.get("GOOGLE_API_KEY") ?? ""
const OPENAI_API_KEY     = Deno.env.get("OPENAI_API_KEY") ?? ""
const GEMINI_IMAGE_MODEL = Deno.env.get("GEMINI_IMAGE_MODEL") ?? "gemini-3.1-flash-image-preview"
const OPENAI_IMAGE_MODEL = Deno.env.get("OPENAI_IMAGE_MODEL") ?? "gpt-image-2"

type Check = { configured: boolean, ok: boolean, status?: number, detail?: string }

async function probe(configured: boolean, url: string, headers: Record<string, string>): Promise<Check> {
  if (!configured) return { configured: false, ok: false }
  try {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(8_000) })
    const body = res.ok ? "" : (await res.text().catch(() => "")).slice(0, 160)
    return { configured: true, ok: res.ok, status: res.status, ...(body ? { detail: body } : {}) }
  } catch (e) {
    return { configured: true, ok: false, detail: String(e).slice(0, 160) }
  }
}

serve(async () => {
  const [fal, gemini, openai] = await Promise.all([
    // Métadonnées du modèle (lecture, gratuit). 401/403 = clé refusée.
    probe(Boolean(FAL_API_KEY), "https://api.fal.ai/v1/models?endpoint_id=fal-ai/nano-banana-2/edit",
      { "Authorization": `Key ${FAL_API_KEY}` }),
    probe(Boolean(GOOGLE_API_KEY), `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_IMAGE_MODEL}`,
      { "x-goog-api-key": GOOGLE_API_KEY }),
    probe(Boolean(OPENAI_API_KEY), `https://api.openai.com/v1/models/${OPENAI_IMAGE_MODEL}`,
      { "Authorization": `Bearer ${OPENAI_API_KEY}` }),
  ])
  // Modèles image réellement accessibles à cette clé OpenAI (lecture gratuite).
  let openaiImageModels: string[] = []
  if (OPENAI_API_KEY) {
    try {
      const r = await fetch("https://api.openai.com/v1/models", {
        headers: { "Authorization": `Bearer ${OPENAI_API_KEY}` }, signal: AbortSignal.timeout(8_000) })
      const j = await r.json()
      openaiImageModels = (j.data ?? []).map((m: { id: string }) => m.id)
        .filter((id: string) => /image|dall-e/i.test(id)).sort()
    } catch { /* ignore */ }
  }
  const body = {
    checked_at: new Date().toISOString(),
    openai_image_models: openaiImageModels,
    providers: { fal, gemini: { model: GEMINI_IMAGE_MODEL, ...gemini }, openai: { model: OPENAI_IMAGE_MODEL, ...openai } },
    fallback_ready: gemini.ok || openai.ok,
  }
  return new Response(JSON.stringify(body, null, 2), { headers: { "Content-Type": "application/json" } })
})

// Supabase Edge Function — purge du bucket transitoire `tryon-temp`.
//
// tryon-generate supprime ses fichiers à la fin de chaque essayage. Si le
// runtime est tué entre l'upload et le nettoyage, la photo (visage) restait
// pour toujours. Cette fonction supprime tout objet de plus de 15 minutes.
//
// Appelée chaque heure par pg_cron (job `tryon-temp-purge`). Idempotente et
// sans paramètre : n'importe quel appel authentifié ne peut que supprimer des
// fichiers temporaires déjà périmés.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from "https://esm.sh/@supabase/supabase-js@2"

const admin = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
)

serve(async () => {
  const { data, error } = await admin.rpc("tryon_temp_stale_objects", { p_min_age: "15 minutes" })
  if (error) {
    console.error("[tryon-temp-purge] listing failed:", error)
    return Response.json({ ok: false, error: "listing_failed" }, { status: 500 })
  }
  const names: string[] = (data ?? []).map((r: { name: string }) => r.name)
  if (names.length === 0) return Response.json({ ok: true, removed: 0 })

  const { error: removeError } = await admin.storage.from("tryon-temp").remove(names)
  if (removeError) {
    console.error("[tryon-temp-purge] remove failed:", removeError)
    return Response.json({ ok: false, error: "remove_failed", pending: names.length }, { status: 500 })
  }
  console.log(`[tryon-temp-purge] removed ${names.length} stale object(s)`)
  return Response.json({ ok: true, removed: names.length })
})

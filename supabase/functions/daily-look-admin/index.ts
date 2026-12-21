// Supabase Edge Function: daily-look-admin
//
// Lets the product owner quote, generate, review, publish and discard "daily editorial
// looks". Auth is a dedicated shared secret (x-admin-secret), not a Supabase JWT.
// All database and storage access uses the service role. Never log the secret, the
// admin header or signed URLs.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from "https://esm.sh/@supabase/supabase-js@2"
import { downloadFalImage, falGenerate } from "../_shared/fal-queue.ts"
import {
  buildPrompt,
  callCount,
  costRecord,
  canDiscard,
  type Localized,
  type LookSpec,
  type ProviderStage,
  secretsMatch,
  validateLookSpec,
} from "./look.ts"

// Loosely typed on purpose: the schema is not generated for this project.
// deno-lint-ignore no-explicit-any
type Db = ReturnType<typeof createClient<any, "public", any>>
type Out = { status: number; body: Record<string, unknown> }
type LookRow = {
  id: string
  look_date: string
  status: "draft" | "published"
  title: Localized
  image_path: string
  published_at: string | null
}

const DRAFTS_BUCKET = "daily-looks-drafts"
const PUBLISHED_BUCKET = "daily-looks"
const SIGNED_URL_TTL_S = 3600
const GENERATE_DEADLINE_MS = 120_000
const DEFAULT_MODEL_EDIT = "fal-ai/nano-banana-2/edit"
const UNIQUE_VIOLATION = "23505"

const ok = (body: Record<string, unknown>): Out => ({ status: 200, body })
const fail = (status: number, code: string, error: string): Out => ({
  status,
  body: { error, code },
})
const dbFail = (what: string, e: { message: string }): Out => {
  console.error(`[daily-look-admin] ${what}: ${e.message}`)
  return fail(500, "database_error", `Database error while ${what}.`)
}
const storageFail = (what: string, e: { message: string }): Out => {
  console.error(`[daily-look-admin] ${what}: ${e.message}`)
  return fail(500, "storage_error", `Storage error while ${what}.`)
}
const rollbackFailed = (state: string): Out =>
  fail(500, "rollback_failed", `A step failed and the rollback also failed. State left: ${state}`)
const notConfigured = (name: string): Out =>
  fail(503, "not_configured", `Server configuration is missing: ${name}.`)

const todayUtc = (): string => new Date().toISOString().slice(0, 10)
const isString = (v: unknown): v is string => typeof v === "string" && v.length > 0

// ---------------------------------------------------------------- configuration

type Pricing = { modelText: string; modelEdit: string; unitCost: number }

function readPricing(): Pricing | Out {
  const modelText = Deno.env.get("DAILY_LOOK_MODEL_TEXT")
  if (!modelText) return notConfigured("DAILY_LOOK_MODEL_TEXT")
  const unitCost = Number(Deno.env.get("DAILY_LOOK_UNIT_COST_USD"))
  if (!Number.isFinite(unitCost) || unitCost <= 0) return notConfigured("DAILY_LOOK_UNIT_COST_USD")
  return { modelText, modelEdit: Deno.env.get("DAILY_LOOK_MODEL_EDIT") || DEFAULT_MODEL_EDIT, unitCost }
}

const isOut = (v: Pricing | Out): v is Out => "status" in v

function parseSpec(raw: unknown): { spec: LookSpec } | Out {
  const result = validateLookSpec(raw)
  if (!result.ok) {
    return { status: 400, body: { error: "Invalid look spec.", code: "invalid_spec", details: result.errors } }
  }
  return { spec: result.spec }
}

function quoteFor(spec: LookSpec, pricing: Pricing) {
  const calls = callCount(spec)
  const { imageUrls } = buildPrompt(spec)
  return {
    calls,
    unit_cost_usd: pricing.unitCost,
    estimate_usd: {
      min: Number((calls.min * pricing.unitCost).toFixed(5)),
      max: Number((calls.max * pricing.unitCost).toFixed(5)),
    },
    model: imageUrls.length === 0 ? pricing.modelText : pricing.modelEdit,
  }
}

// ---------------------------------------------------------------------- actions

function handleQuote(body: Record<string, unknown>): Out {
  const pricing = readPricing()
  if (isOut(pricing)) return pricing
  const parsed = parseSpec(body.spec)
  if ("status" in parsed) return parsed
  return ok(quoteFor(parsed.spec, pricing))
}

async function recordCost(
  db: Db,
  stage: ProviderStage,
  unitCost: number,
  ms: number,
  success: boolean,
): Promise<number | null> {
  const row = costRecord(stage, unitCost, success)
  const { data, error } = await db.from("generation_costs").insert({
    user_id: null,
    tier: "daily_look",
    provider: row.provider,
    attempts: row.attempts,
    cost_usd: Number(row.cost_usd.toFixed(5)),
    duration_ms: ms,
    success: row.success,
  }).select("id").single()
  if (error) {
    console.error(`[daily-look-admin] cost telemetry failed: ${error.message}`)
    return null
  }
  return data.id as number
}

async function markCostFailed(db: Db, costId: number | null): Promise<void> {
  if (costId === null) return
  const { error } = await db.from("generation_costs").update({ success: false }).eq("id", costId)
  if (error) console.error(`[daily-look-admin] cost update failed: ${error.message}`)
}

async function handleGenerate(db: Db, body: Record<string, unknown>): Promise<Out> {
  const pricing = readPricing()
  if (isOut(pricing)) return pricing
  const apiKey = Deno.env.get("FAL_API_KEY")
  if (!apiKey) return notConfigured("FAL_API_KEY")
  const parsed = parseSpec(body.spec)
  if ("status" in parsed) return parsed
  const { spec } = parsed

  const quote = quoteFor(spec, pricing)
  const confirmed = body.confirmed_cost_usd
  if (typeof confirmed !== "number" || !Number.isFinite(confirmed) || confirmed < quote.estimate_usd.max) {
    return {
      status: 409,
      body: {
        error: `Confirmed cost must be at least the quoted maximum (${quote.estimate_usd.max} USD).`,
        code: "cost_not_confirmed",
        estimate_usd: quote.estimate_usd,
      },
    }
  }

  const { prompt, imageUrls } = buildPrompt(spec)
  const started = Date.now()
  // One deadline for submit, poll and download, so the whole call stays under the platform limit.
  const deadline = started + GENERATE_DEADLINE_MS
  const state: { stage: ProviderStage } = { stage: "none" }
  let bytes: Uint8Array
  try {
    const { imageUrl } = await falGenerate({
      apiKey,
      model: quote.model,
      prompt,
      imageUrls,
      aspectRatio: "9:16",
      timeoutMs: deadline - Date.now(),
      onAccepted: () => {
        state.stage = "accepted"
      },
    })
    state.stage = "completed"
    // Billing is recorded before download/upload/insert so a later timeout never loses it.
    const costId = await recordCost(db, state.stage, pricing.unitCost, Date.now() - started, true)
    try {
      bytes = await downloadFalImage(apiKey, imageUrl, Math.max(1_000, deadline - Date.now()))
    } catch (e) {
      await markCostFailed(db, costId)
      throw e
    }
    return await storeDraft(db, spec, bytes, costId)
  } catch (e) {
    console.error(`[daily-look-admin] generation failed: ${e instanceof Error ? e.message : "unknown"}`)
    if (state.stage === "accepted") await recordCost(db, state.stage, pricing.unitCost, Date.now() - started, false)
    return fail(502, "generation_failed", "The image provider failed to produce an image.")
  }
}

async function storeDraft(db: Db, spec: LookSpec, bytes: Uint8Array, costId: number | null): Promise<Out> {
  const path = `${spec.look_date}/${crypto.randomUUID()}.jpg`
  const upload = await db.storage.from(DRAFTS_BUCKET).upload(path, bytes, { contentType: "image/jpeg" })
  if (upload.error) {
    await markCostFailed(db, costId)
    return storageFail("uploading the draft image", upload.error)
  }

  const items = spec.items.map(({ kind, catalog_id, name, maker }) => ({ kind, catalog_id, name, maker }))
  const modelRef = "body_part_id" in spec.model ? spec.model.body_part_id : null
  const inserted = await db.from("daily_looks").insert({
    look_date: spec.look_date,
    status: "draft",
    title: spec.title,
    image_path: path,
    model_ref: modelRef,
    items,
  }).select("id").single()
  if (inserted.error) {
    await markCostFailed(db, costId)
    await db.storage.from(DRAFTS_BUCKET).remove([path])
    return dbFail("saving the draft", inserted.error)
  }

  const signed = await db.storage.from(DRAFTS_BUCKET).createSignedUrl(path, SIGNED_URL_TTL_S)
  if (signed.error) return storageFail("signing the draft URL", signed.error)
  return ok({ id: inserted.data.id, look_date: spec.look_date, draft_url: signed.data.signedUrl })
}

async function handleListDrafts(db: Db): Promise<Out> {
  const { data, error } = await db.from("daily_looks")
    .select("id, look_date, title, items, image_path")
    .eq("status", "draft")
    .order("created_at", { ascending: false })
  if (error) return dbFail("listing drafts", error)
  const rows = data as (LookRow & { items: unknown })[]
  if (rows.length === 0) return ok({ drafts: [] })

  const signed = await db.storage.from(DRAFTS_BUCKET)
    .createSignedUrls(rows.map((r) => r.image_path), SIGNED_URL_TTL_S)
  if (signed.error) return storageFail("signing draft URLs", signed.error)
  const drafts = rows.map((r, i) => ({
    id: r.id,
    look_date: r.look_date,
    title: r.title,
    items: r.items,
    draft_url: signed.data[i]?.signedUrl ?? null,
  }))
  return ok({ drafts })
}

async function fetchLook(db: Db, id: string): Promise<LookRow | Out> {
  const { data, error } = await db.from("daily_looks")
    .select("id, look_date, status, title, image_path, published_at")
    .eq("id", id).maybeSingle()
  if (error) return dbFail("reading the look", error)
  if (!data) return fail(404, "not_found", "No look with this id.")
  return data as LookRow
}

const isLook = (v: LookRow | Out): v is LookRow => "look_date" in v

/** Draft -> published. The row update claims the date first, so a duplicate writes nothing. */
async function publishLook(db: Db, id: string): Promise<Out> {
  const look = await fetchLook(db, id)
  if (!isLook(look)) return look
  if (look.status !== "draft") return fail(409, "not_a_draft", "Only a draft can be published.")

  const draftPath = look.image_path
  const publicPath = `${look.look_date}.jpg`
  const claim = await db.from("daily_looks")
    .update({ status: "published", image_path: publicPath, published_at: new Date().toISOString() })
    .eq("id", id).eq("status", "draft")
  if (claim.error) {
    if (claim.error.code === UNIQUE_VIOLATION) {
      return fail(409, "already_published", `A look is already published for ${look.look_date}.`)
    }
    return dbFail("publishing the look", claim.error)
  }

  // Returns a rollback_failed error when the row cannot be put back, else the original error.
  const abort = async (original: Out): Promise<Out> => {
    const { error } = await db.from("daily_looks")
      .update({ status: "draft", image_path: draftPath, published_at: null }).eq("id", id)
    if (!error) return original
    console.error(`[daily-look-admin] revert after failed publish: ${error.message}`)
    return rollbackFailed(
      `look ${id} is marked published with image_path ${publicPath} but the image may be missing; ` +
        `the draft image is still at ${DRAFTS_BUCKET}/${draftPath}.`,
    )
  }
  const download = await db.storage.from(DRAFTS_BUCKET).download(draftPath)
  if (download.error) return await abort(storageFail("reading the draft image", download.error))
  const upload = await db.storage.from(PUBLISHED_BUCKET)
    .upload(publicPath, download.data, { contentType: "image/jpeg", upsert: true })
  if (upload.error) return await abort(storageFail("publishing the image", upload.error))
  // The draft copy is no longer needed; a leftover file is harmless, so only log.
  const cleanup = await db.storage.from(DRAFTS_BUCKET).remove([draftPath])
  if (cleanup.error) console.error(`[daily-look-admin] draft cleanup: ${cleanup.error.message}`)
  return ok({ id, look_date: look.look_date, status: "published" })
}

/** Published -> draft: moves the image back to the private bucket. Returns the bytes for rollback. */
async function demoteLook(db: Db, look: LookRow): Promise<{ bytes: Blob; draftPath: string } | Out> {
  const download = await db.storage.from(PUBLISHED_BUCKET).download(look.image_path)
  if (download.error) return storageFail("reading the published image", download.error)
  const draftPath = `${look.look_date}/${crypto.randomUUID()}.jpg`
  const upload = await db.storage.from(DRAFTS_BUCKET)
    .upload(draftPath, download.data, { contentType: "image/jpeg" })
  if (upload.error) return storageFail("moving the image to drafts", upload.error)
  const update = await db.from("daily_looks")
    .update({ status: "draft", image_path: draftPath, published_at: null }).eq("id", look.id)
  if (update.error) {
    await db.storage.from(DRAFTS_BUCKET).remove([draftPath])
    return dbFail("demoting the look", update.error)
  }
  return { bytes: download.data, draftPath }
}

/** Puts a demoted look back. Returns null on success, else a rollback_failed error. The draft copy is
 *  deleted only after both the image and the row are restored. */
async function restorePublished(
  db: Db,
  look: LookRow,
  bytes: Blob,
  draftPath: string,
): Promise<Out | null> {
  const upload = await db.storage.from(PUBLISHED_BUCKET)
    .upload(look.image_path, bytes, { contentType: "image/jpeg", upsert: true })
  if (upload.error) {
    console.error(`[daily-look-admin] restore image: ${upload.error.message}`)
    return rollbackFailed(
      `look ${look.id} is a draft; its image is kept at ${DRAFTS_BUCKET}/${draftPath} ` +
        `and was not restored to ${PUBLISHED_BUCKET}/${look.image_path}.`,
    )
  }
  const update = await db.from("daily_looks")
    .update({ status: "published", image_path: look.image_path, published_at: look.published_at })
    .eq("id", look.id)
  if (update.error) {
    console.error(`[daily-look-admin] restore row: ${update.error.message}`)
    return rollbackFailed(
      `look ${look.id} is still a draft pointing at ${DRAFTS_BUCKET}/${draftPath}; ` +
        `its image was restored to ${PUBLISHED_BUCKET}/${look.image_path}.`,
    )
  }
  const cleanup = await db.storage.from(DRAFTS_BUCKET).remove([draftPath])
  if (cleanup.error) console.error(`[daily-look-admin] draft cleanup: ${cleanup.error.message}`)
  return null
}

async function handleDiscard(db: Db, body: Record<string, unknown>): Promise<Out> {
  if (!isString(body.id)) return fail(400, "invalid_request", "id is required.")
  const look = await fetchLook(db, body.id)
  if (!isLook(look)) return look

  let replacement: LookRow | null = null
  if (body.replacement_id !== undefined && body.replacement_id !== null) {
    if (!isString(body.replacement_id)) return fail(400, "invalid_request", "replacement_id must be a string.")
    const found = await fetchLook(db, body.replacement_id)
    if (!isLook(found)) return found
    if (found.status !== "draft" || found.look_date !== look.look_date || found.id === look.id) {
      return fail(400, "invalid_replacement", "The replacement must be another draft for the same date.")
    }
    replacement = found
  }

  const verdict = canDiscard(look, todayUtc(), replacement && { title: replacement.title }, look.title)
  if (!verdict.ok) return fail(409, "discard_refused", verdict.reason)

  if (replacement) {
    if (look.status !== "published") return fail(400, "invalid_request", "Only a published look can be swapped.")
    const demoted = await demoteLook(db, look)
    if ("status" in demoted) return demoted
    const published = await publishLook(db, replacement.id)
    if (published.status !== 200) {
      const restoreError = await restorePublished(db, look, demoted.bytes, demoted.draftPath)
      return restoreError ?? published
    }
    // The old look stays as a draft, so a swap never loses an image.
    return ok({ ok: true })
  }

  const bucket = look.status === "published" ? PUBLISHED_BUCKET : DRAFTS_BUCKET
  // Row first: an orphan image is harmless, a row without an image is not.
  const deleted = await db.from("daily_looks").delete().eq("id", look.id)
  if (deleted.error) return dbFail("deleting the look", deleted.error)
  const removed = await db.storage.from(bucket).remove([look.image_path])
  if (removed.error) {
    console.error(`[daily-look-admin] image delete: ${removed.error.message}`)
    return fail(
      500,
      "image_delete_failed",
      `The look was deleted but its image could not be removed (${bucket}/${look.image_path}); the orphan file is harmless.`,
    )
  }
  return ok({ ok: true })
}

// ------------------------------------------------------------------------ server

async function route(req: Request): Promise<Out> {
  if (req.method !== "POST") return fail(405, "method_not_allowed", "Use POST.")
  const secret = Deno.env.get("DAILY_LOOK_ADMIN_SECRET")
  if (!secret) return notConfigured("DAILY_LOOK_ADMIN_SECRET")
  if (!secretsMatch(req.headers.get("x-admin-secret"), secret)) {
    return fail(401, "unauthorized", "Unauthorized.")
  }

  let body: Record<string, unknown>
  try {
    const parsed = await req.json()
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("not an object")
    body = parsed
  } catch {
    return fail(400, "invalid_json", "The request body must be a JSON object.")
  }

  if (body.action === "quote") return handleQuote(body)

  const url = Deno.env.get("SUPABASE_URL")
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")
  if (!url) return notConfigured("SUPABASE_URL")
  if (!key) return notConfigured("SUPABASE_SERVICE_ROLE_KEY")
  const db = createClient(url, key, { auth: { persistSession: false } })

  switch (body.action) {
    case "generate":
      return await handleGenerate(db, body)
    case "list_drafts":
      return await handleListDrafts(db)
    case "publish":
      return isString(body.id) ? await publishLook(db, body.id) : fail(400, "invalid_request", "id is required.")
    case "discard":
      return await handleDiscard(db, body)
    default:
      return fail(400, "unknown_action", "Unknown action.")
  }
}

serve(async (req: Request) => {
  let out: Out
  try {
    out = await route(req)
  } catch (e) {
    console.error(`[daily-look-admin] unhandled: ${e instanceof Error ? e.message : "unknown"}`)
    out = fail(500, "internal_error", "Unexpected server error.")
  }
  return new Response(JSON.stringify(out.body), {
    status: out.status,
    headers: { "Content-Type": "application/json" },
  })
})

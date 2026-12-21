// Pure logic for the daily-look-admin function: validation, prompt building,
// discard rules and constant-time secret comparison. No network, no env, no clock.

export const LANGS = ["fr", "en", "de", "es", "it", "pt"] as const
export type Localized = Record<(typeof LANGS)[number], string>
export type LookItem = {
  kind: "clothing" | "jewelry" | "accessory"
  catalog_id: string | null
  name: Localized
  maker: string | null
  description: string | null // required when imagined
  reference_url: string | null // required when catalog_id or maker is set
}
export type LookModel = { body_part_id: string; image_url: string } | { description: string }
export type LookSpec = {
  look_date: string // YYYY-MM-DD
  title: Localized
  model: LookModel
  items: LookItem[] // 1…8
  style_note: string | null
}

const MAX_ITEMS = 8
const DISCARD_WINDOW_DAYS = 7
// Device timezones span UTC-12..UTC+14, so the date a phone shows as "today" can be one
// day behind or ahead of the server's UTC date. The window is widened by a day on each
// side so a look that is live on some device is never discarded without the same-title rule.
const TIMEZONE_MARGIN_DAYS = 1
const DAY_MS = 86_400_000
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/

export function isImagined(item: LookItem): boolean {
  return item.catalog_id === null && item.maker === null
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === "string" && v.trim().length > 0
}

/** Parses a real calendar date into UTC milliseconds, or null. */
function parseDate(s: unknown): number | null {
  if (typeof s !== "string") return null
  const m = DATE_RE.exec(s)
  if (!m) return null
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const ms = Date.UTC(y, mo - 1, d)
  const back = new Date(ms)
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) {
    return null
  }
  return ms
}

function checkLocalized(value: unknown, path: string, errors: string[]): void {
  if (!isRecord(value)) {
    for (const lang of LANGS) errors.push(`${path}.${lang}: missing`)
    return
  }
  for (const lang of LANGS) {
    if (!isNonEmptyString(value[lang])) errors.push(`${path}.${lang}: missing or empty`)
  }
}

function optionalString(v: unknown): string | null | undefined {
  if (v === undefined || v === null) return null
  return typeof v === "string" ? v : undefined // undefined => wrong type
}

function checkItem(raw: unknown, i: number, errors: string[]): LookItem | null {
  const p = `items[${i}]`
  if (!isRecord(raw)) {
    errors.push(`${p}: must be an object`)
    return null
  }
  const before = errors.length
  if (raw.kind !== "clothing" && raw.kind !== "jewelry" && raw.kind !== "accessory") {
    errors.push(`${p}.kind: must be clothing, jewelry or accessory`)
  }
  checkLocalized(raw.name, `${p}.name`, errors)

  const catalogId = optionalString(raw.catalog_id)
  const maker = optionalString(raw.maker)
  const description = optionalString(raw.description)
  const referenceUrl = optionalString(raw.reference_url)
  if (catalogId === undefined) errors.push(`${p}.catalog_id: must be a string or null`)
  if (maker === undefined) errors.push(`${p}.maker: must be a string or null`)
  if (description === undefined) errors.push(`${p}.description: must be a string or null`)
  if (referenceUrl === undefined) errors.push(`${p}.reference_url: must be a string or null`)
  if (maker !== undefined && maker !== null && maker.trim() === "") {
    errors.push(`${p}.maker: must not be empty`)
  }

  if (catalogId !== undefined && maker !== undefined) {
    const imagined = catalogId === null && maker === null
    if (imagined) {
      if (description !== undefined && !(description && description.trim())) {
        errors.push(`${p}.description: required for an imagined piece`)
      }
      if (referenceUrl) {
        errors.push(`${p}.reference_url: not allowed on an imagined piece`)
      }
    } else if (referenceUrl !== undefined && !(referenceUrl && referenceUrl.startsWith("https://"))) {
      errors.push(`${p}.reference_url: an https:// URL is required for a real piece`)
    }
  }
  return errors.length === before ? (raw as unknown as LookItem) : null
}

function checkModel(raw: unknown, errors: string[]): void {
  if (!isRecord(raw)) {
    errors.push("model: must be an object")
    return
  }
  if ("body_part_id" in raw || "image_url" in raw) {
    if (!isNonEmptyString(raw.body_part_id)) {
      errors.push("model.body_part_id: missing or empty")
    } else if (!UUID_RE.test(raw.body_part_id)) {
      errors.push("model.body_part_id: must be a UUID")
    }
    if (!isNonEmptyString(raw.image_url) || !raw.image_url.startsWith("https://")) {
      errors.push("model.image_url: an https:// URL is required")
    }
  } else if (!isNonEmptyString(raw.description)) {
    errors.push("model.description: missing or empty")
  }
}

export function validateLookSpec(
  input: unknown,
): { ok: true; spec: LookSpec } | { ok: false; errors: string[] } {
  const errors: string[] = []
  if (!isRecord(input)) return { ok: false, errors: ["spec: must be an object"] }

  if (parseDate(input.look_date) === null) {
    errors.push("look_date: must be a real date formatted YYYY-MM-DD")
  }
  checkLocalized(input.title, "title", errors)
  checkModel(input.model, errors)

  if (!Array.isArray(input.items) || input.items.length < 1 || input.items.length > MAX_ITEMS) {
    errors.push(`items: must contain 1 to ${MAX_ITEMS} pieces`)
  }
  if (Array.isArray(input.items)) {
    input.items.forEach((it, i) => checkItem(it, i, errors))
  }
  const note = input.style_note
  if (note !== undefined && note !== null && typeof note !== "string") {
    errors.push("style_note: must be a string or null")
  }

  if (errors.length > 0) return { ok: false, errors }
  const items = (input.items as Record<string, unknown>[]).map((it) => ({
    ...it,
    catalog_id: it.catalog_id ?? null,
    maker: it.maker ?? null,
    description: it.description ?? null,
    reference_url: it.reference_url ?? null,
  })) as LookItem[]
  return {
    ok: true,
    spec: {
      look_date: input.look_date as string,
      title: input.title as Localized,
      model: input.model as LookModel,
      items,
      style_note: (note as string | null | undefined) ?? null,
    },
  }
}

export function buildPrompt(spec: LookSpec): { prompt: string; imageUrls: string[] } {
  const imageUrls: string[] = []
  const lines: string[] = [
    "Editorial fashion photograph of a full-length model, dressed from head to toe.",
    "Vertical 9:16 framing, sober editorial background, natural soft light.",
  ]

  if ("image_url" in spec.model) {
    imageUrls.push(spec.model.image_url)
    lines.push("image 1: the model. Keep this person's face, body and proportions.")
  } else {
    lines.push(`The model: ${spec.model.description}.`)
  }

  for (const item of spec.items) {
    if (isImagined(item)) {
      lines.push(`Imagined piece (${item.kind}): ${item.description}.`)
    } else if (item.reference_url) {
      imageUrls.push(item.reference_url)
      lines.push(
        `image ${imageUrls.length}: a ${item.kind} piece (${item.name.en}). ` +
          "Reproduce it faithfully, exactly as shown, without adding anything.",
      )
    }
  }

  if (spec.style_note) lines.push(`Style: ${spec.style_note}`)
  return { prompt: lines.join("\n"), imageUrls }
}

export function callCount(spec: LookSpec): { min: number; max: number } {
  const real = spec.items.filter((it) => !isImagined(it)).length
  return { min: 1, max: real === 0 ? 1 : real }
}

function sameTitle(a: Localized, b: Localized): boolean {
  return LANGS.every((l) => a[l] === b[l])
}

export function canDiscard(
  look: { status: "draft" | "published"; look_date: string },
  today: string,
  replacement: { title: Localized } | null,
  currentTitle: Localized,
): { ok: true } | { ok: false; reason: string } {
  if (look.status === "draft") return { ok: true }
  const day = parseDate(look.look_date)
  const now = parseDate(today)
  if (day === null || now === null) return { ok: false, reason: "invalid date" }
  const inWindow = day >= now - TIMEZONE_MARGIN_DAYS * DAY_MS &&
    day <= now + (DISCARD_WINDOW_DAYS + TIMEZONE_MARGIN_DAYS) * DAY_MS
  if (!inWindow) return { ok: true }
  if (replacement && sameTitle(replacement.title, currentTitle)) return { ok: true }
  return {
    ok: false,
    reason: `a published look dated ${look.look_date} is live (or about to be, in some timezone) within ` +
      `${DISCARD_WINDOW_DAYS} days of today; ` +
      "only a replacement keeping the same title is allowed",
  }
}

/** Constant-time comparison: never exits early on the first differing byte. */
export function secretsMatch(given: string | null, expected: string): boolean {
  if (expected.length === 0) return false
  const enc = new TextEncoder()
  const a = enc.encode(given ?? "")
  const b = enc.encode(expected)
  const len = Math.max(a.length, b.length)
  let diff = a.length ^ b.length
  for (let i = 0; i < len; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0)
  return given !== null && diff === 0
}

/** What the provider did: nothing billable, job accepted (billed), or job completed (billed). */
export type ProviderStage = "none" | "accepted" | "completed"

/**
 * Cost row for generation_costs. A job fal accepted is billed even if a later step
 * (poll, download, upload, insert) fails, so the real unit cost is recorded then.
 * `provider` is the model name actually used, as tryon-generate records its provider.
 */
export function costRecord(
  stage: ProviderStage,
  unitCostUsd: number,
  success: boolean,
  model: string,
): { attempts: number; cost_usd: number; provider: string; success: boolean } {
  const billed = stage !== "none"
  return {
    attempts: billed ? 1 : 0,
    cost_usd: billed ? unitCostUsd : 0,
    provider: billed ? model : "none",
    success: success && billed,
  }
}


/** Model and unit price read from the secrets; null means "not configured". */
export type ModelConfig = {
  modelText: string | null
  unitCostText: number | null
  modelEdit: string | null
  unitCostEdit: number | null
}

/** A positive finite price from a secret string, else null. */
export function parsePrice(raw: string | null | undefined): number | null {
  if (raw === null || raw === undefined || raw.trim() === "") return null
  const n = Number(raw)
  return Number.isFinite(n) && n > 0 ? n : null
}

/**
 * Picks the model for a look and the price of THAT model: the text model when the look has no
 * reference image, the edit model otherwise. When what is needed is not configured, `missing`
 * names the secret, so the caller can refuse before any provider call.
 */
export function pickModel(
  imageCount: number,
  cfg: ModelConfig,
):
  | { ok: true; kind: "text" | "edit"; model: string; unitCost: number }
  | { ok: false; missing: string } {
  if (imageCount === 0) {
    if (!cfg.modelText) return { ok: false, missing: "DAILY_LOOK_MODEL_TEXT" }
    if (cfg.unitCostText === null) return { ok: false, missing: "DAILY_LOOK_UNIT_COST_USD" }
    return { ok: true, kind: "text", model: cfg.modelText, unitCost: cfg.unitCostText }
  }
  if (!cfg.modelEdit) return { ok: false, missing: "DAILY_LOOK_MODEL_EDIT" }
  if (cfg.unitCostEdit === null) return { ok: false, missing: "DAILY_LOOK_UNIT_COST_EDIT_USD" }
  return { ok: true, kind: "edit", model: cfg.modelEdit, unitCost: cfg.unitCostEdit }
}

/** How far a generate call got. `rejected` = fal answered the submit with a non-2xx status;
 *  `submit_uncertain` = submit timed out, hit a network error or got an unusable 2xx answer. */
export type GenerateStage = "not_sent" | "rejected" | "submit_uncertain" | "accepted" | "completed"

/**
 * What to tell the caller and what to trace after a failed generate.
 * `billed`: true = a job exists; false = definitely none; null = unknown (the field is omitted).
 * `traceCost`: write a failed generation_costs row now (a possibly-billed job must leave a trace);
 * a completed job already has its row.
 */
export function billingDecision(
  stage: GenerateStage,
): { billed: boolean | null; traceCost: boolean } {
  switch (stage) {
    case "not_sent":
    case "rejected":
      return { billed: false, traceCost: false }
    case "submit_uncertain":
      return { billed: null, traceCost: true }
    case "accepted":
      return { billed: true, traceCost: true }
    case "completed":
      return { billed: true, traceCost: false }
  }
}

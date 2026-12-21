import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts"
import {
  buildPrompt,
  callCount,
  costRecord,
  billingDecision,
  canDiscard,
  type ModelConfig,
  parsePrice,
  pickModel,
  type Localized,
  type LookItem,
  type LookSpec,
  secretsMatch,
  validateLookSpec,
} from "./look.ts"

const loc = (s: string): Localized => ({ fr: s, en: s, de: s, es: s, it: s, pt: s })

const imaginedItem = (n: string): LookItem => ({
  kind: "clothing",
  catalog_id: null,
  name: loc(n),
  maker: null,
  description: `an imagined ${n}`,
  reference_url: null,
})

const realItem = (n: string, url: string, maker: string | null = null): LookItem => ({
  kind: "jewelry",
  catalog_id: "cat-" + n,
  name: loc(n),
  maker,
  description: null,
  reference_url: url,
})

const imaginedSpec = (): LookSpec => ({
  look_date: "2026-12-25",
  title: loc("Winter light"),
  model: { description: "a tall woman with short dark hair" },
  items: [imaginedItem("coat")],
  style_note: null,
})

const errorsOf = (input: unknown): string[] => {
  const r = validateLookSpec(input)
  assert(!r.ok)
  return r.ok ? [] : r.errors
}

Deno.test("valid fully imagined spec passes", () => {
  const r = validateLookSpec(imaginedSpec())
  assertEquals(r.ok, true)
})

Deno.test("missing language in title is reported", () => {
  const spec = imaginedSpec() as unknown as { title: Record<string, string> }
  delete spec.title.de
  const errors = errorsOf(spec)
  assert(errors.some((e) => e.includes("title.de")))
})

Deno.test("imagined item with maker is rejected", () => {
  // maker set => real piece, which then needs an https reference_url
  const item = { ...imaginedItem("coat"), maker: "Some Maker" }
  const errors = errorsOf({ ...imaginedSpec(), items: [item] })
  assert(errors.some((e) => e.includes("items[0].reference_url")))
})

Deno.test("imagined item with reference_url is rejected", () => {
  const item = { ...imaginedItem("coat"), reference_url: "https://example.com/a.jpg" }
  const errors = errorsOf({ ...imaginedSpec(), items: [item] })
  assert(errors.some((e) => e.includes("items[0].reference_url")))
})

Deno.test("real item without https reference_url is rejected", () => {
  const http = realItem("ring", "http://example.com/r.jpg")
  const none = { ...realItem("pin", "https://x.test/p.jpg"), reference_url: null }
  const e1 = errorsOf({ ...imaginedSpec(), items: [http] })
  const e2 = errorsOf({ ...imaginedSpec(), items: [none] })
  assert(e1.some((e) => e.includes("items[0].reference_url")))
  assert(e2.some((e) => e.includes("items[0].reference_url")))
})

Deno.test("all errors are returned together", () => {
  const spec = {
    ...imaginedSpec(),
    look_date: "not-a-date", // 1
    items: [
      { ...imaginedItem("coat"), description: null }, // 2
      { ...imaginedItem("hat"), reference_url: "https://x.test/h.jpg" }, // 3
    ],
  }
  const errors = errorsOf(spec)
  assertEquals(errors.length, 3)
  assert(errors.some((e) => e.includes("look_date")))
  assert(errors.some((e) => e.includes("items[0].description")))
  assert(errors.some((e) => e.includes("items[1].reference_url")))
})

Deno.test("impossible date 2026-02-30 is rejected", () => {
  const errors = errorsOf({ ...imaginedSpec(), look_date: "2026-02-30" })
  assert(errors.some((e) => e.includes("look_date")))
})

Deno.test("buildPrompt orders model then real items", () => {
  const spec: LookSpec = {
    ...imaginedSpec(),
    model: { body_part_id: "3f2b8c1e-5a4d-4e7b-9c1a-0d2e6f8a7b90", image_url: "https://x.test/model.jpg" },
    items: [
      realItem("ringa", "https://x.test/a.jpg"),
      imaginedItem("coat"),
      realItem("ringb", "https://x.test/b.jpg"),
    ],
  }
  const { imageUrls, prompt } = buildPrompt(spec)
  assertEquals(imageUrls, [
    "https://x.test/model.jpg",
    "https://x.test/a.jpg",
    "https://x.test/b.jpg",
  ])
  assert(prompt.includes("image 1"))
  assert(prompt.includes("image 2"))
  assert(prompt.includes("image 3"))
  assert(prompt.includes("9:16"))
})

Deno.test("buildPrompt for imagined look has no image", () => {
  const { imageUrls, prompt } = buildPrompt(imaginedSpec())
  assertEquals(imageUrls.length, 0)
  assert(prompt.includes("a tall woman with short dark hair"))
  assert(prompt.includes("an imagined coat"))
})

Deno.test("buildPrompt never contains a maker name", () => {
  const spec: LookSpec = {
    ...imaginedSpec(),
    items: [realItem("ring", "https://x.test/a.jpg", "Maison Zorglub"), imaginedItem("coat")],
  }
  const { prompt } = buildPrompt(spec)
  assert(!prompt.includes("Zorglub"))
})

Deno.test("callCount imagined → 1..1 ; 3 real items → 1..3", () => {
  assertEquals(callCount(imaginedSpec()), { min: 1, max: 1 })
  const spec: LookSpec = {
    ...imaginedSpec(),
    items: [
      realItem("a", "https://x.test/a.jpg"),
      realItem("b", "https://x.test/b.jpg"),
      realItem("c", "https://x.test/c.jpg"),
    ],
  }
  assertEquals(callCount(spec), { min: 1, max: 3 })
})

Deno.test("canDiscard draft → ok", () => {
  const r = canDiscard({ status: "draft", look_date: "2026-12-21" }, "2026-12-21", null, loc("T"))
  assertEquals(r.ok, true)
})

Deno.test("canDiscard published today → refused", () => {
  const r = canDiscard({ status: "published", look_date: "2026-12-21" }, "2026-12-21", null, loc("T"))
  assertEquals(r.ok, false)
})

Deno.test("canDiscard window is today-1 .. today+8 (device timezones): edges refused, outside ok", () => {
  const today = "2026-12-21"
  const t = loc("T")
  const at = (d: string) => canDiscard({ status: "published", look_date: d }, today, null, t).ok
  assertEquals(at("2026-12-20"), false) // yesterday: still "today" on a device west of UTC
  assertEquals(at("2026-12-28"), false) // J+7
  assertEquals(at("2026-12-29"), false) // J+8: J+7 on a device east of UTC
  assertEquals(at("2026-12-30"), true) // J+9
  assertEquals(at("2026-12-19"), true) // two days ago
})

Deno.test("canDiscard published today with same-title replacement → ok", () => {
  const r = canDiscard(
    { status: "published", look_date: "2026-12-21" },
    "2026-12-21",
    { title: loc("T") },
    loc("T"),
  )
  assertEquals(r.ok, true)
})

Deno.test("canDiscard with different-title replacement → refused", () => {
  const other = { ...loc("T"), pt: "Other" }
  const r = canDiscard(
    { status: "published", look_date: "2026-12-21" },
    "2026-12-21",
    { title: other },
    loc("T"),
  )
  assertEquals(r.ok, false)
})

Deno.test("secretsMatch: equal → true ; different length / null / empty expected → false", () => {
  assertEquals(secretsMatch("s3cret-value", "s3cret-value"), true)
  assertEquals(secretsMatch("s3cret", "s3cret-value"), false)
  assertEquals(secretsMatch("s3cret-valuX", "s3cret-value"), false)
  assertEquals(secretsMatch(null, "s3cret-value"), false)
  assertEquals(secretsMatch("", ""), false)
  assertEquals(secretsMatch("anything", ""), false)
})

Deno.test("validateLookSpec rejects a non-UUID model.body_part_id before any spend", () => {
  const errors = errorsOf({
    ...imaginedSpec(),
    model: { body_part_id: "bp1", image_url: "https://x.test/m.jpg" },
  })
  assert(errors.includes("model.body_part_id: must be a UUID"))
})

Deno.test("costRecord: an accepted job is billed even when a later step fails", () => {
  assertEquals(costRecord("accepted", 0.08, false, "fal-ai/m/edit"), {
    attempts: 1, cost_usd: 0.08, provider: "fal-ai/m/edit", success: false,
  })
  assertEquals(costRecord("completed", 0.08, true, "fal-ai/m/edit").success, true)
  assertEquals(costRecord("none", 0.08, false, "fal-ai/m/edit"), {
    attempts: 0, cost_usd: 0, provider: "none", success: false,
  })
})

const fullConfig: ModelConfig = {
  modelText: "fal-ai/text",
  unitCostText: 0.04,
  modelEdit: "fal-ai/edit",
  unitCostEdit: 0.08,
}

Deno.test("pickModel: text model and text price without reference image", () => {
  assertEquals(pickModel(0, fullConfig), { ok: true, kind: "text", model: "fal-ai/text", unitCost: 0.04 })
})

Deno.test("pickModel: edit model and edit price with reference images", () => {
  assertEquals(pickModel(2, fullConfig), { ok: true, kind: "edit", model: "fal-ai/edit", unitCost: 0.08 })
})

Deno.test("pickModel: a missing edit price or model names the secret; text-only is unaffected", () => {
  assertEquals(pickModel(1, { ...fullConfig, unitCostEdit: null }), {
    ok: false, missing: "DAILY_LOOK_UNIT_COST_EDIT_USD",
  })
  assertEquals(pickModel(1, { ...fullConfig, modelEdit: null }), { ok: false, missing: "DAILY_LOOK_MODEL_EDIT" })
  assertEquals(pickModel(0, { ...fullConfig, modelEdit: null, unitCostEdit: null }).ok, true)
})

Deno.test("pickModel: a missing text price or model names the secret; edit-only is unaffected", () => {
  assertEquals(pickModel(0, { ...fullConfig, unitCostText: null }), {
    ok: false, missing: "DAILY_LOOK_UNIT_COST_USD",
  })
  assertEquals(pickModel(0, { ...fullConfig, modelText: null }), { ok: false, missing: "DAILY_LOOK_MODEL_TEXT" })
  assertEquals(pickModel(3, { ...fullConfig, modelText: null, unitCostText: null }).ok, true)
})

Deno.test("parsePrice: positive finite numbers only", () => {
  assertEquals(parsePrice("0.08"), 0.08)
  assertEquals(parsePrice(" 0.5 "), 0.5)
  for (const bad of [undefined, null, "", "  ", "0", "-1", "abc", "Infinity"]) {
    assertEquals(parsePrice(bad), null)
  }
})

Deno.test("billingDecision: each stage says what is billed and what to trace", () => {
  assertEquals(billingDecision("not_sent"), { billed: false, traceCost: false })
  assertEquals(billingDecision("rejected"), { billed: false, traceCost: false })
  assertEquals(billingDecision("submit_uncertain"), { billed: null, traceCost: true })
  assertEquals(billingDecision("accepted"), { billed: true, traceCost: true })
  assertEquals(billingDecision("completed"), { billed: true, traceCost: false })
})

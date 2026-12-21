// Minimal fal.ai queue client: submit one job, poll until it completes, return the image URL.
// Written fresh for daily-look-admin; tryon-generate keeps its own copy and is not touched.

const FAL_QUEUE_URL = "https://queue.fal.run"
const POLL_INTERVAL_MS = 2_000
const HTTP_STEP_TIMEOUT_MS = 15_000

export type FalGenerateOptions = {
  apiKey: string
  model: string
  prompt: string
  imageUrls: string[]
  aspectRatio: "9:16"
  timeoutMs: number
  /** Called once fal has accepted the job: from then on the call is billed. */
  onAccepted?: () => void
}

/**
 * The submit call failed. `rejected`: fal answered with a non-2xx status, so no job exists.
 * `submit_uncertain`: timeout, network error or an unusable 2xx answer: a job may exist and be billed.
 */
export class FalSubmitError extends Error {
  constructor(readonly stage: "rejected" | "submit_uncertain", message: string) {
    super(message)
    this.name = "FalSubmitError"
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function step(url: string, init: RequestInit, until: number): Promise<Response> {
  const ms = Math.max(1_000, Math.min(HTTP_STEP_TIMEOUT_MS, until - Date.now()))
  return await fetch(url, { ...init, signal: AbortSignal.timeout(ms) })
}

/** Submits one job and waits for it. Exactly one provider call is made (attempts is always 1). */
export async function falGenerate(
  opts: FalGenerateOptions,
): Promise<{ imageUrl: string; attempts: number }> {
  const until = Date.now() + opts.timeoutMs
  const auth = { "Authorization": `Key ${opts.apiKey}` }
  const input: Record<string, unknown> = {
    prompt: opts.prompt,
    aspect_ratio: opts.aspectRatio,
    output_format: "jpeg",
    num_images: 1,
  }
  if (opts.imageUrls.length > 0) input.image_urls = opts.imageUrls

  // From the moment the submit request leaves, a failure without a definite answer may still
  // have created (and billed) a job: those failures are "uncertain", not "rejected".
  let submit: Response
  try {
    submit = await step(`${FAL_QUEUE_URL}/${opts.model}`, {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json", "X-Fal-Store-IO": "0" },
      body: JSON.stringify(input),
    }, until)
  } catch (e) {
    throw new FalSubmitError("submit_uncertain", `fal submit failed: ${e instanceof Error ? e.name : "unknown"}`)
  }
  if (!submit.ok) {
    const detail = await submit.text().catch(() => "")
    throw new FalSubmitError("rejected", `fal submit HTTP ${submit.status}: ${detail.slice(0, 300)}`)
  }
  const submitted = await submit.json().catch(() => null)
  const statusUrl: string | undefined = submitted?.status_url
  const responseUrl: string | undefined = submitted?.response_url
  const cancelUrl: string | undefined = submitted?.cancel_url
  if (!statusUrl || !responseUrl) {
    throw new FalSubmitError("submit_uncertain", "fal: no status/response URL in submit response")
  }

  opts.onAccepted?.()
  try {
    while (Date.now() + POLL_INTERVAL_MS < until) {
      await sleep(POLL_INTERVAL_MS)
      let statusRes = await step(statusUrl, { headers: auth }, until)
      if (statusRes.status >= 500) {
        // A transient 5xx must not abandon a job that is already billed: retry the poll once.
        await sleep(POLL_INTERVAL_MS)
        statusRes = await step(statusUrl, { headers: auth }, until)
      }
      if (!statusRes.ok) throw new Error(`fal status HTTP ${statusRes.status}`)
      const status = (await statusRes.json().catch(() => ({}))).status as string | undefined

      if (status === "COMPLETED") {
        const res = await step(responseUrl, { headers: auth }, until + 10_000)
        if (!res.ok) throw new Error(`fal result HTTP ${res.status}`)
        const json = await res.json()
        const imageUrl: string | undefined = json.images?.[0]?.url ?? json.image?.url ??
          json.output?.[0]?.url
        if (!imageUrl) throw new Error("fal: job done but no image URL in response")
        return { imageUrl, attempts: 1 }
      }
      if (status === "FAILED" || status === "ERROR" || status === "CANCELLED") {
        throw new Error(`fal job failed with status: ${status}`)
      }
    }
    throw new Error(`fal timed out after ${Math.round(opts.timeoutMs / 1000)} s`)
  } catch (e) {
    if (cancelUrl) {
      fetch(cancelUrl, { method: "PUT", headers: auth, signal: AbortSignal.timeout(3_000) })
        .catch(() => {})
    }
    throw e
  }
}

const FAL_HOST_SUFFIXES = [".fal.media", ".fal.run", ".fal.ai"]

/** True only for an https URL on a fal host (fal.media, fal.run, fal.ai or a subdomain). */
export function isFalHost(rawUrl: string): boolean {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return false
  }
  if (url.protocol !== "https:") return false
  const host = url.hostname.toLowerCase()
  return FAL_HOST_SUFFIXES.some((suffix) => host === suffix.slice(1) || host.endsWith(suffix))
}

/**
 * Downloads a generated image. If the anonymous request is refused, retries once with the key,
 * but only on a fal host: any other host is fetched without the Authorization header.
 */
export async function downloadFalImage(
  apiKey: string,
  imageUrl: string,
  timeoutMs: number,
): Promise<Uint8Array> {
  const until = Date.now() + timeoutMs
  let res = await step(imageUrl, {}, until)
  if ((res.status === 403 || res.status === 404) && isFalHost(imageUrl)) {
    res = await step(imageUrl, { headers: { "Authorization": `Key ${apiKey}` } }, until)
  }
  if (!res.ok) throw new Error(`fal: image download failed ${res.status}`)
  return new Uint8Array(await res.arrayBuffer())
}

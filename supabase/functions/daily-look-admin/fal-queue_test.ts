import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts"
import { isFalHost } from "../_shared/fal-queue.ts"

Deno.test("isFalHost: fal hosts and their subdomains over https", () => {
  for (const u of [
    "https://v3.fal.media/files/abc.jpg",
    "https://fal.media/x.jpg",
    "https://queue.fal.run/result",
    "https://storage.googleapis.fal.ai/x",
    "https://fal.ai/x",
  ]) assertEquals(isFalHost(u), true, u)
})

Deno.test("isFalHost: look-alike, foreign, non-https and invalid URLs never get the key", () => {
  for (const u of [
    "https://evilfal.media/x.jpg",
    "https://fal.media.evil.example/x.jpg",
    "https://example.com/fal.media/x.jpg",
    "https://user:pw@evil.example/?h=fal.media",
    "http://v3.fal.media/x.jpg",
    "not a url",
    "",
  ]) assertEquals(isFalHost(u), false, u)
})

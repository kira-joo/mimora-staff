import { parseEgyptPostBody } from "./egypt-post.parse";
import type { ProviderOutcome, TrackingProvider } from "./tracking.types";

/** The endpoint is a constant: nothing a user types ever chooses the host (no SSRF). */
export const EGYPT_POST_ENDPOINT = "https://egyptpost.gov.eg/ar-eg/TrackTrace/GetShipmentDetails?Barcode=";
export const MAX_RESPONSE_BYTES = 512 * 1024;

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

const looksLikeHtml = (text: string, contentType: string | null) => /text\/html/i.test(contentType ?? "") || /^\s*(<!doctype html|<html|<)/i.test(text);

/** Reads at most `limit` bytes; returns null when the body is larger (never buffers an unbounded response). */
async function readCapped(response: Response, limit: number): Promise<string | null> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limit) return null;
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8").decode(bytes);
}

/**
 * Egypt Post. From some networks the endpoint answers 403 with a Cloudflare "you have been blocked" page: that is
 * reported as `unavailable("blocked")` and never worked around — the carrier tracking link remains the fallback.
 */
export function createEgyptPostProvider(fetchImpl: FetchLike = (input, init) => fetch(input, init)): TrackingProvider {
  return {
    id: "egypt-post",
    label: "Egypt Post",
    async fetchTracking(trackingNumber, { signal }): Promise<ProviderOutcome> {
      let response: Response;
      try {
        response = await fetchImpl(EGYPT_POST_ENDPOINT + encodeURIComponent(trackingNumber), {
          method: "GET",
          headers: { Accept: "application/json", "User-Agent": "MimoraTracking/1.0" },
          redirect: "manual",
          cache: "no-store",
          signal,
        });
      } catch (error) {
        const aborted = signal.aborted || (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError"));
        return { kind: "unavailable", reason: aborted ? "timeout" : "network" };
      }

      if (response.status === 403) return { kind: "unavailable", reason: "blocked" };
      if (response.status === 429) return { kind: "unavailable", reason: "rate_limited" };

      let text: string | null;
      try {
        text = await readCapped(response, MAX_RESPONSE_BYTES);
      } catch (error) {
        const aborted = signal.aborted || (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError"));
        return { kind: "unavailable", reason: aborted ? "timeout" : "network" };
      }
      if (text === null) return { kind: "unavailable", reason: "malformed" };

      if (looksLikeHtml(text, response.headers.get("content-type"))) return { kind: "unavailable", reason: "blocked" };
      if (!response.ok) return { kind: "unavailable", reason: "http_error" };

      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        return { kind: "unavailable", reason: "malformed" };
      }
      return parseEgyptPostBody(json);
    },
  };
}

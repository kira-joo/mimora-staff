import { get as httpsGet } from "node:https";
import { Readable } from "node:stream";
import { parseEgyptPostBody } from "./egypt-post.parse";
import { normalizeTrackingBarcode } from "./tracking-barcode";
import type { ProviderOutcome, TrackingProvider } from "./tracking.types";

/** The endpoint is a constant: nothing a user types ever chooses the host (no SSRF). */
export const EGYPT_POST_ENDPOINT = "https://egyptpost.gov.eg/ar-EG/TrackTrace/GetShipmentDetails?barcode=";
export const MAX_RESPONSE_BYTES = 512 * 1024;

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

// Fetch authentication uses the query string. Keep that URL out of Next's fetch logs and cache instrumentation.
export const zenRowsRequest: FetchLike = (input, init) => new Promise((resolve, reject) => {
  const request = httpsGet(input, { signal: init.signal ?? undefined, headers: { Accept: "application/json" } }, (response) => {
    const headers = new Headers();
    for (const [name, value] of Object.entries(response.headers)) {
      if (typeof value === "string") headers.set(name, value);
    }
    const status = response.statusCode ?? 502;
    if ([204, 205, 304].includes(status)) {
      response.destroy();
      resolve(new Response(null, { status, headers }));
      return;
    }
    const body = Readable.toWeb(response, { strategy: { highWaterMark: 1 } });
    resolve(new Response(body as ReadableStream<Uint8Array>, { status, headers }));
  });
  request.once("error", reject);
});

const looksLikeHtml = (text: string, contentType: string | null) => /text\/html/i.test(contentType ?? "") || /^\s*(<!doctype html|<html|<)/i.test(text);

/** Reads at most `limit` bytes; returns null when the body is larger (never buffers an unbounded response). */
async function readCapped(response: Response, limit: number): Promise<string | null> {
  const declared = Number(response.headers.get("content-length"));
  if (declared > limit) {
    void response.body?.cancel().catch(() => undefined);
    return null;
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      void reader.cancel().catch(() => undefined);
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

const ZENROWS_ENDPOINT = "https://api.zenrows.com/v1/";

export function createEgyptPostProvider(fetchImpl: FetchLike = zenRowsRequest): TrackingProvider {
  return {
    id: "egypt-post",
    label: "Egypt Post",
    async fetchTracking(trackingNumber, { signal }): Promise<ProviderOutcome> {
      const barcode = normalizeTrackingBarcode(trackingNumber);
      if (!/^[A-Z0-9]{1,64}$/.test(barcode)) return { kind: "not_found" };
      const apiKey = process.env.ZENROWS_API_KEY?.trim();
      if (!apiKey) return { kind: "unavailable", reason: "configuration" };

      // Adaptive Stealth owns js_render and premium_proxy. ZenRows rejects explicit overrides.
      const params = new URLSearchParams({
        apikey: apiKey,
        url: EGYPT_POST_ENDPOINT + encodeURIComponent(barcode),
        mode: "auto",
        original_status: "true",
      });
      let response: Response;
      try {
        response = await fetchImpl(ZENROWS_ENDPOINT + "?" + params, {
          method: "GET",
          headers: { Accept: "application/json" },
          redirect: "manual",
          cache: "no-store",
          signal,
        });
      } catch (error) {
        const aborted = signal.aborted || (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError"));
        return { kind: "unavailable", reason: aborted ? "timeout" : "network" };
      }

      if (!response.ok) {
        void response.body?.cancel().catch(() => undefined);
        const reason = response.status === 403 ? "blocked" : response.status === 429 ? "rate_limited" : "http_error";
        return { kind: "unavailable", reason };
      }

      let text: string | null;
      try {
        text = await readCapped(response, MAX_RESPONSE_BYTES);
      } catch (error) {
        const aborted = signal.aborted || (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError"));
        return { kind: "unavailable", reason: aborted ? "timeout" : "network" };
      }
      if (text === null) return { kind: "unavailable", reason: "malformed" };

      if (looksLikeHtml(text, response.headers.get("content-type"))) return { kind: "unavailable", reason: "blocked" };

      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        return { kind: "unavailable", reason: "malformed" };
      }
      return parseEgyptPostBody(json, barcode);
    },
  };
}

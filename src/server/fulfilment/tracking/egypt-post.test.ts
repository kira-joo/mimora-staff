import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EGYPT_POST_ENDPOINT, MAX_RESPONSE_BYTES, createEgyptPostProvider, zenRowsRequest } from "./egypt-post.adapter";
import { parseEgyptDateTime, parseEgyptPostBody } from "./egypt-post.parse";
import { PROVIDER_TIMEOUT_MS } from "./shipment-tracking-service";
import type { ProviderOutcome } from "./tracking.types";

const DELIVERED = JSON.parse(readFileSync(join(__dirname, "__fixtures__/egypt-post-delivered.json"), "utf8"));
const clone = () => structuredClone(DELIVERED);
const found = (outcome: ProviderOutcome) => {
  if (outcome.kind !== "found") throw new Error(`expected found, got ${JSON.stringify(outcome)}`);
  return outcome.tracking;
};

describe("parseEgyptDateTime", () => {
  it("parses Arabic month names and AM/PM markers (Cairo, fixed +02:00)", () => {
    expect(parseEgyptDateTime("02 ديسمبر 2026", "08:09 صباحاً")).toBe("2026-12-02T06:09:00.000Z");
    expect(parseEgyptDateTime("02 ديسمبر 2026", "02:42 مساءً")).toBe("2026-12-02T12:42:00.000Z");
    expect(parseEgyptDateTime("29 نوفمبر 2026", "12:05 صباحاً")).toBe("2026-11-28T22:05:00.000Z");
    expect(parseEgyptDateTime("29 نوفمبر 2026", "12:05 مساءً")).toBe("2026-11-29T10:05:00.000Z");
  });
  it("accepts Arabic-Indic digits and 24-hour times", () => {
    expect(parseEgyptDateTime("٠٢ ديسمبر ٢٠٢٦", "١٤:٤٢")).toBe("2026-12-02T12:42:00.000Z");
  });
  it.each([
    [null, "08:09 صباحاً"],
    ["02 ديسمبر 2026", null],
    ["02 شهر 2026", "08:09 صباحاً"],
    ["31 فبراير 2026", "08:09 صباحاً"],
    ["02 ديسمبر 2026", "25:00"],
    ["02 ديسمبر 2026", "13:00 مساءً"],
    ["02 ديسمبر 2026", "08:09 غداً"],
    ["12/02/2026", "08:09"],
  ])("returns null when %s / %s is not unambiguous", (date, time) => {
    expect(parseEgyptDateTime(date, time)).toBeNull();
  });
});

describe("parseEgyptPostBody — the real delivered response", () => {
  const tracking = found(parseEgyptPostBody(clone()));

  it("drops the all-null placeholder step and keeps the four real ones, oldest first", () => {
    expect(tracking.events).toHaveLength(4);
    expect(tracking.events.map((event) => event.step)).toEqual([2, 3, 4, 5]);
  });
  it("keeps Arabic verbatim, trims stray spaces and nulls the blanks", () => {
    const first = tracking.events[0]!;
    expect(first).toMatchObject({ description: "تم استلام الشحنة من العميل", stage: "تم استلام الشحنة", country: "مصر", city: "الجيزة", location: "خالد بن الوليد", date: "29 نوفمبر 2026", time: "10:21 صباحاً" });
    expect(first.occurredAt).toBe("2026-11-29T08:21:00.000Z");
  });
  it("completed = isFinished, current = isCurrent, and isFinished does NOT mean delivered", () => {
    expect(tracking.events.map((event) => event.isFinished)).toEqual([true, true, true, false]);
    expect(tracking.events.filter((event) => event.isCurrent).map((event) => event.step)).toEqual([5]);
  });
  it("derives delivered from the current event's own wording", () => {
    expect(tracking.status).toBe("delivered");
    expect(tracking.currentDescription).toBe("تم تسليم الشحنة");
    expect(tracking.caseText).toBe("1");
  });
});

describe("parseEgyptPostBody — derived cases", () => {
  it("in transit: the current event is not the delivery", () => {
    const body = clone();
    body.data.data = body.data.data.slice(0, 4).map((step: { isCurrent: boolean }, index: number) => ({ ...step, isCurrent: index === 3 }));
    const tracking = found(parseEgyptPostBody(body));
    expect(tracking.status).toBe("in_transit");
    expect(tracking.currentDescription).toBe("الشحنة مع مندوب التوصيل");
  });
  it("delivered is still recognised by the stage text alone", () => {
    const body = clone();
    body.data.data[4].itemStatus = "نص آخر";
    expect(found(parseEgyptPostBody(body)).status).toBe("delivered");
  });
  it("with no current event the last real event stands in", () => {
    const body = clone();
    for (const step of body.data.data) step.isCurrent = false;
    expect(found(parseEgyptPostBody(body)).currentDescription).toBe("تم تسليم الشحنة");
  });
  it("empty events with a recognised barcode is pending, not not-found", () => {
    const body = clone();
    body.data.data = [];
    expect(found(parseEgyptPostBody(body))).toMatchObject({ status: "pending", events: [], currentDescription: null });
  });
  it("only placeholders and a barcode is pending too", () => {
    const body = clone();
    body.data.data = [body.data.data[0]];
    expect(found(parseEgyptPostBody(body)).status).toBe("pending");
  });
  it.each([
    ["null data", { success: true, errorMessages: [], data: null }],
    ["no barcode and no steps", { success: true, errorMessages: [], data: { barcode: null, case: 0, data: [] } }],
    ["success false with errors", { success: false, errorMessages: ["رقم الشحنة غير صحيح"], data: null }],
  ])("%s is not_found", (_label, body) => {
    expect(parseEgyptPostBody(body)).toEqual({ kind: "not_found" });
  });
  it.each([[null], ["text"], [[]], [{}], [{ success: "yes" }]])("a body that is not the expected envelope (%j) is malformed, never a verdict on the number", (body) => {
    expect(parseEgyptPostBody(body)).toEqual({ kind: "unavailable", reason: "malformed" });
  });
  it("tolerates nulls, numbers and strings in every field without throwing", () => {
    const body = { success: true, errorMessages: null, data: { barcode: 123, case: "x", data: [{ status: "7", date: 5, time: null, country: 1, city: undefined, location: "", itemStatus: 9, mainStatus: " ", isCurrent: "true", isFinished: 1 }, "junk", null, 4] } };
    const tracking = found(parseEgyptPostBody(body));
    expect(tracking.events).toHaveLength(1);
    expect(tracking.events[0]).toMatchObject({ description: "9", stage: null, step: 7, date: "5", time: null, occurredAt: null, country: "1", city: null, location: null, isCurrent: false, isFinished: false });
    expect(tracking.caseText).toBe("x");
  });
  it("events without a parseable time keep the provider's step order, then provider order", () => {
    const body = clone();
    for (const step of body.data.data) {
      step.date = null;
      step.time = null;
      step.itemStatus = step.itemStatus ?? "x";
    }
    body.data.data = [body.data.data[3], body.data.data[1], body.data.data[2]];
    expect(found(parseEgyptPostBody(body)).events.map((event) => event.step)).toEqual([2, 3, 4]);
  });
  it("sorts a newest-first response oldest first", () => {
    const body = clone();
    body.data.data = [...body.data.data].reverse();
    expect(found(parseEgyptPostBody(body)).events.map((event) => event.step)).toEqual([2, 3, 4, 5]);
  });
});

describe("createEgyptPostProvider (no network: injected fetch)", () => {
  beforeEach(() => vi.stubEnv("ZENROWS_API_KEY", "test-key"));
  afterEach(() => vi.unstubAllEnvs());
  const signal = () => new AbortController().signal;
  const json = (body: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" }, ...init });
  const run = (response: Response | (() => Promise<Response>), number = "EJ000000000EG") =>
    createEgyptPostProvider(async () => (typeof response === "function" ? response() : response)).fetchTracking(number, { signal: signal() });

  it("uses ZenRows Adaptive Stealth and preserves upstream HTTP status", async () => {
    let seen: { url: string; init: RequestInit } | undefined;
    const provider = createEgyptPostProvider(async (url, init) => {
      seen = { url, init };
      return json(DELIVERED);
    });
    const outcome = await provider.fetchTracking(" ej000000000eg ", { signal: signal() });
    expect(outcome.kind).toBe("found");
    const request = new URL(seen!.url);
    expect(request.origin + request.pathname).toBe("https://api.zenrows.com/v1/");
    expect(Object.fromEntries(request.searchParams)).toEqual({
      apikey: "test-key", mode: "auto", original_status: "true", url: EGYPT_POST_ENDPOINT + "EJ000000000EG",
    });
    expect(seen!.init.redirect).toBe("manual");
  });
  it("rejects a response for a different barcode", async () => {
    expect(await run(json(DELIVERED), "EJ111111111EG")).toEqual({ kind: "unavailable", reason: "malformed" });
  });
  it("fails safely with no key and makes no request", async () => {
    vi.stubEnv("ZENROWS_API_KEY", "");
    const fetch = vi.fn();
    const result = await createEgyptPostProvider(fetch).fetchTracking("EJ609907743EG", { signal: signal() });
    expect(result).toEqual({ kind: "unavailable", reason: "configuration" });
    expect(fetch).not.toHaveBeenCalled();
  });
  it("parses the real response", async () => expect(found(await run(json(DELIVERED))).status).toBe("delivered"));
  it("a Cloudflare 403 HTML page is blocked", async () => expect(await run(new Response("<html><body>Sorry, you have been blocked</body></html>", { status: 403, headers: { "content-type": "text/html" } }))).toEqual({ kind: "unavailable", reason: "blocked" }));
  it("HTML with a 200 is blocked too", async () => expect(await run(new Response("<!DOCTYPE html><html></html>", { status: 200 }))).toEqual({ kind: "unavailable", reason: "blocked" }));
  it("429 is rate_limited", async () => expect(await run(new Response("slow down", { status: 429 }))).toEqual({ kind: "unavailable", reason: "rate_limited" }));
  it("a 500 with JSON is http_error", async () => expect(await run(json({ message: "boom" }, { status: 500 }))).toEqual({ kind: "unavailable", reason: "http_error" }));
  it("malformed JSON is malformed", async () => expect(await run(new Response("{not json", { status: 200, headers: { "content-type": "application/json" } }))).toEqual({ kind: "unavailable", reason: "malformed" }));
  it("a body over the cap is malformed", async () => expect(await run(new Response("a".repeat(MAX_RESPONSE_BYTES + 1), { status: 200 }))).toEqual({ kind: "unavailable", reason: "malformed" }));
  it("a network failure is network", async () => expect(await run(async () => Promise.reject(new TypeError("fetch failed")))).toEqual({ kind: "unavailable", reason: "network" }));
  it("an abort is timeout", async () => {
    const controller = new AbortController();
    const provider = createEgyptPostProvider(async () => {
      controller.abort();
      throw new DOMException("aborted", "AbortError");
    });
    expect(await provider.fetchTracking("X1", { signal: controller.signal })).toEqual({ kind: "unavailable", reason: "timeout" });
  });
  it("a real timeout signal times out", async () => {
    const provider = createEgyptPostProvider((_url, init) => new Promise((_resolve, reject) => init.signal!.addEventListener("abort", () => reject(new DOMException("t", "TimeoutError")))));
    expect(await provider.fetchTracking("X1", { signal: AbortSignal.timeout(20) })).toEqual({ kind: "unavailable", reason: "timeout" });
  });
  it("a recognised Egypt Post invalid barcode is not_found", async () => expect(await run(json({ success: false, errorMessages: ["رقم الشحنة غير صحيح"], data: null }))).toEqual({ kind: "not_found" }));
  it("other carrier error envelopes are unavailable", async () => expect(await run(json({ success: false, errorMessages: ["x"], data: null }))).toEqual({ kind: "unavailable", reason: "http_error" }));
  it("a matching barcode without an events array is malformed", async () => expect(await run(json({ success: true, data: { barcode: DELIVERED.data.barcode } }))).toEqual({ kind: "unavailable", reason: "malformed" }));
});

// Opt in explicitly to make one billable request using the configured local secret.
it.runIf(process.env.RUN_ZENROWS_LIVE_TEST === "1")("fetches the known delivered shipment through the real server adapter", async () => {
  const provider = createEgyptPostProvider(async (url, init) => {
    const response = await zenRowsRequest(url, init);
    const cost = response.headers.get("x-request-cost");
    console.info("Live ZenRows HTTP status:", response.status, "| X-Request-Cost:", cost && /^\d+(?:\.\d+)?$/.test(cost) ? Number(cost) : "unreported");
    return response;
  });
  const outcome = await provider.fetchTracking("EJ609907743EG", { signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS) });
  if (outcome.kind !== "found") {
    throw new Error(outcome.kind === "unavailable" ? `ZenRows lookup unavailable (${outcome.reason})` : "Carrier did not find the live test barcode");
  }
  expect(outcome.tracking.status).toBe("delivered");
  expect(outcome.tracking.events.length).toBeGreaterThanOrEqual(4);
}, PROVIDER_TIMEOUT_MS + 2_000);

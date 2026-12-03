import { describe, expect, it, vi } from "vitest";
import { RateLimitExceededError } from "../../core/rate-limit/enforce-rate-limit";
import { FRESH_MS, MANUAL_REFRESH_WINDOW_MS, cacheKey, createShipmentTrackingService, type CacheRecord, type TrackingCacheStore, type TrackingSubject } from "./shipment-tracking-service";
import type { NormalizedTracking, ProviderOutcome, TrackingProvider } from "./tracking.types";

const SUBJECT: TrackingSubject = { provider: "egypt-post", trackingNumber: "EJ1" };
const tracking = (status: NormalizedTracking["status"]): NormalizedTracking => ({ status, currentDescription: "d", caseText: null, events: [] });

function harness(initial: CacheRecord | null = null) {
  let clock = new Date("2026-12-02T12:00:00Z");
  let record: CacheRecord | null = initial;
  let lastManual: Date | null = null;
  const store: TrackingCacheStore = {
    read: async () => record,
    claimRefresh: async () => true,
    save: async (_s, _lease, next) => void (record = next),
    claimManualRefresh: async (_s, now, windowMs) => {
      if (lastManual && now.getTime() - lastManual.getTime() < windowMs) return false;
      lastManual = now;
      return true;
    },
  };
  const outcomes: Array<ProviderOutcome | (() => Promise<ProviderOutcome>)> = [];
  const fetchTracking = vi.fn(async (...args: [string, { signal: AbortSignal }]): Promise<ProviderOutcome> => {
    void args;
    const next = outcomes.shift();
    if (!next) throw new Error("no outcome queued");
    return typeof next === "function" ? next() : next;
  });
  const provider: TrackingProvider = { id: "egypt-post", label: "Egypt Post", fetchTracking };
  const service = createShipmentTrackingService({ store, getProvider: (id) => (id === "egypt-post" ? provider : undefined), now: () => clock, onError: () => undefined });
  return { service, outcomes, fetchTracking, advance: (ms: number) => void (clock = new Date(clock.getTime() + ms)), record: () => record };
}

describe("shipment tracking service — freshness and caching", () => {
  it("fetches on a cold cache and serves the result", async () => {
    const h = harness();
    h.outcomes.push({ kind: "found", tracking: tracking("in_transit") });
    expect(await h.service.get(SUBJECT)).toMatchObject({ availability: "ok", stale: false, status: "in_transit", fetchedAt: "2026-12-02T12:00:00.000Z" });
    expect(h.fetchTracking).toHaveBeenCalledTimes(1);
  });

  it("serves from cache until exactly five minutes", async () => {
    const h = harness();
    h.outcomes.push({ kind: "found", tracking: tracking("in_transit") }, { kind: "found", tracking: tracking("in_transit") });
    await h.service.get(SUBJECT);
    h.advance(5 * 60_000 - 1000);
    await h.service.get(SUBJECT);
    expect(h.fetchTracking).toHaveBeenCalledTimes(1);
    h.advance(1000);
    await h.service.get(SUBJECT);
    expect(h.fetchTracking).toHaveBeenCalledTimes(2);
  });

  it("keeps a delivered shipment indefinitely", async () => {
    const h = harness();
    h.outcomes.push({ kind: "found", tracking: tracking("delivered") });
    await h.service.get(SUBJECT);
    h.advance(365 * 24 * 60 * 60_000);
    expect(await h.service.get(SUBJECT)).toMatchObject({ status: "delivered" });
    expect(h.fetchTracking).toHaveBeenCalledTimes(1);
  });

  it("not found is cached for 1 h", async () => {
    const h = harness();
    h.outcomes.push({ kind: "not_found" }, { kind: "not_found" });
    expect(await h.service.get(SUBJECT)).toMatchObject({ availability: "not_found", status: "unknown", events: [] });
    h.advance(FRESH_MS.notFound - 1000);
    await h.service.get(SUBJECT);
    expect(h.fetchTracking).toHaveBeenCalledTimes(1);
    h.advance(2000);
    await h.service.get(SUBJECT);
    expect(h.fetchTracking).toHaveBeenCalledTimes(2);
  });

  it("negative-caches unavailable for 5 min so a blocked provider is not hammered", async () => {
    const h = harness();
    h.outcomes.push({ kind: "unavailable", reason: "blocked" }, { kind: "unavailable", reason: "blocked" });
    expect(await h.service.get(SUBJECT)).toMatchObject({ availability: "unavailable", stale: false, fetchedAt: null, status: "unknown" });
    h.advance(FRESH_MS.unavailable - 1000);
    await h.service.get(SUBJECT);
    expect(h.fetchTracking).toHaveBeenCalledTimes(1);
    h.advance(2000);
    await h.service.get(SUBJECT);
    expect(h.fetchTracking).toHaveBeenCalledTimes(2);
  });

  it("serves the previous good data, marked stale, while the provider fails — and recovers", async () => {
    const h = harness();
    h.outcomes.push({ kind: "found", tracking: tracking("in_transit") }, { kind: "unavailable", reason: "timeout" }, { kind: "found", tracking: tracking("delivered") });
    await h.service.get(SUBJECT);
    h.advance(FRESH_MS.active + 1000);
    expect(await h.service.get(SUBJECT)).toMatchObject({ availability: "ok", stale: true, status: "in_transit", fetchedAt: "2026-12-02T12:00:00.000Z" });
    h.advance(FRESH_MS.unavailable + 1000);
    expect(await h.service.get(SUBJECT)).toMatchObject({ availability: "ok", stale: false, status: "delivered" });
  });

  it.each([
    { kind: "not_found" },
    { kind: "found", tracking: tracking("pending") },
  ] satisfies ProviderOutcome[])("retains real events after an empty refresh ($kind)", async (outcome) => {
    const h = harness();
    const original = tracking("in_transit");
    original.events = [{ description: "scan", stage: null, step: null, date: null, time: null, occurredAt: null, country: null, city: null, location: null, isCurrent: true, isFinished: false }];
    h.outcomes.push({ kind: "found", tracking: original }, outcome);
    await h.service.get(SUBJECT);
    h.advance(FRESH_MS.active);
    expect(await h.service.get(SUBJECT)).toMatchObject({ availability: "ok", stale: true, events: original.events, fetchedAt: "2026-12-02T12:00:00.000Z" });
  });

  it("shares one in-flight fetch between concurrent readers", async () => {
    const h = harness();
    let release!: () => void;
    h.outcomes.push(() => new Promise<ProviderOutcome>((resolve) => (release = () => resolve({ kind: "found", tracking: tracking("in_transit") }))));
    const all = Promise.all([h.service.get(SUBJECT), h.service.get(SUBJECT), h.service.get(SUBJECT)]);
    await vi.waitFor(() => expect(h.fetchTracking).toHaveBeenCalledTimes(1));
    release();
    const views = await all;
    expect(views.every((view) => view.status === "in_transit")).toBe(true);
    expect(h.fetchTracking).toHaveBeenCalledTimes(1);
  });

  it("never throws: a provider that throws, an unknown provider and a broken store all read as unavailable", async () => {
    const h = harness();
    h.fetchTracking.mockRejectedValueOnce(new Error("boom"));
    expect(await h.service.get(SUBJECT)).toMatchObject({ availability: "unavailable" });
    expect(await h.service.get({ provider: "nope", trackingNumber: "X" })).toMatchObject({ availability: "unavailable" });

    const broken = createShipmentTrackingService({
      store: { claimRefresh: async () => true, read: async () => Promise.reject(new Error("db")), save: async () => Promise.reject(new Error("db")), claimManualRefresh: async () => true },
      getProvider: () => ({ id: "egypt-post", label: "x", fetchTracking: async () => ({ kind: "found", tracking: tracking("in_transit") }) }),
      onError: () => undefined,
    });
    expect(await broken.get(SUBJECT)).toMatchObject({ availability: "unavailable" });
  });

  it("passes an abort signal to the provider", async () => {
    const h = harness();
    let received: AbortSignal | undefined;
    h.fetchTracking.mockImplementationOnce(async (_n, opts) => {
      received = opts.signal;
      return { kind: "not_found" };
    });
    await h.service.get(SUBJECT);
    expect(received).toBeInstanceOf(AbortSignal);
  });
});

describe("shipment tracking service — manual refresh", () => {
  it("bypasses freshness, then throttles a second refresh within a minute", async () => {
    const h = harness();
    h.outcomes.push({ kind: "found", tracking: tracking("in_transit") }, { kind: "found", tracking: tracking("delivered") }, { kind: "found", tracking: tracking("delivered") });
    await h.service.get(SUBJECT);
    expect(await h.service.refresh(SUBJECT)).toMatchObject({ status: "delivered" });
    expect(h.fetchTracking).toHaveBeenCalledTimes(2);

    h.advance(MANUAL_REFRESH_WINDOW_MS - 1000);
    await expect(h.service.refresh(SUBJECT)).rejects.toBeInstanceOf(RateLimitExceededError);
    expect(h.fetchTracking).toHaveBeenCalledTimes(2);

    h.advance(2000);
    await expect(h.service.refresh(SUBJECT)).resolves.toMatchObject({ status: "delivered" });
    expect(h.fetchTracking).toHaveBeenCalledTimes(3);
  });

  it("a provider failure on refresh is an unavailable view (stale data kept), not an error", async () => {
    const h = harness();
    h.outcomes.push({ kind: "found", tracking: tracking("in_transit") }, { kind: "unavailable", reason: "blocked" });
    await h.service.get(SUBJECT);
    expect(await h.service.refresh(SUBJECT)).toMatchObject({ availability: "ok", stale: true });
  });

  it("keys the cache by provider and number", () => {
    expect(cacheKey({ ...SUBJECT, trackingNumber: " ej1 " })).toBe("egypt-post:EJ1");
  });
});

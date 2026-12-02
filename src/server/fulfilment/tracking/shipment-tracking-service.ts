import { RateLimitExceededError } from "../../core/rate-limit/enforce-rate-limit";
import type { NormalizedTracking, ProviderOutcome, ShipmentTrackingView, TrackingProvider, UnavailableReason } from "./tracking.types";

/**
 * The unified shipment-tracking service: provider adapters behind a shared cache.
 *
 * - Reads (staff or customer) refresh lazily, only when the cached state is past its freshness window.
 * - Negative results are cached too (not found 1 h, unavailable 5 min), so a blocked or dead provider is not hammered
 *   by every page view; the last good data is kept and served, marked stale, while the provider is failing.
 * - One in-process in-flight fetch per shipment: concurrent readers share it.
 * - A staff manual refresh bypasses freshness but is throttled per shipment (atomic claim in the store).
 * - Reading never throws: any failure becomes an `unavailable` view, so order detail always renders.
 *
 * The store is a port (the real one is database-only, `shipment-tracking-cache-store.ts`) and the provider lookup and
 * clock are injected, so every rule here is testable without a database or a network.
 */
export const FRESH_MS = { active: 30 * 60_000, delivered: 24 * 60 * 60_000, notFound: 60 * 60_000, unavailable: 5 * 60_000 } as const;
export const MANUAL_REFRESH_WINDOW_MS = 60_000;
export const PROVIDER_TIMEOUT_MS = 8_000;
export const CACHE_RETENTION_MS = 30 * 24 * 60 * 60_000;

export interface CacheRecord {
  lastOutcome: "found" | "not_found" | "unavailable";
  unavailableReason?: UnavailableReason;
  fetchedAt: Date;
  lastGood?: { tracking: NormalizedTracking; fetchedAt: Date };
}

export interface TrackingCacheStore {
  read(key: string): Promise<CacheRecord | null>;
  save(subject: TrackingSubject, record: CacheRecord, expiresAt: Date): Promise<void>;
  /** Atomically records a manual refresh at `now` unless one happened within `windowMs`; false when throttled. */
  claimManualRefresh(subject: TrackingSubject, now: Date, windowMs: number): Promise<boolean>;
}

export interface TrackingSubject {
  provider: string;
  trackingNumber: string;
}

export interface ShipmentTrackingServiceDeps {
  store: TrackingCacheStore;
  getProvider: (id: string) => TrackingProvider | undefined;
  now?: () => Date;
  timeoutMs?: number;
  onError?: (message: string, error: unknown) => void;
}

export const cacheKey = (subject: TrackingSubject) => `${subject.provider}:${subject.trackingNumber}`;

function freshnessMs(record: CacheRecord): number {
  if (record.lastOutcome === "not_found") return FRESH_MS.notFound;
  if (record.lastOutcome === "unavailable") return FRESH_MS.unavailable;
  return record.lastGood?.tracking.status === "delivered" ? FRESH_MS.delivered : FRESH_MS.active;
}

export function viewFromRecord(record: CacheRecord | null): ShipmentTrackingView {
  const none: ShipmentTrackingView = { availability: "unavailable", stale: false, fetchedAt: null, status: "unknown", currentDescription: null, events: [] };
  if (!record) return none;
  if (record.lastOutcome === "not_found") return { ...none, availability: "not_found", fetchedAt: record.fetchedAt.toISOString() };
  const good = record.lastOutcome === "found" || record.lastOutcome === "unavailable" ? record.lastGood : undefined;
  if (!good) return none;
  return {
    availability: "ok",
    stale: record.lastOutcome === "unavailable",
    fetchedAt: good.fetchedAt.toISOString(),
    status: good.tracking.status,
    currentDescription: good.tracking.currentDescription,
    events: good.tracking.events,
  };
}

export function createShipmentTrackingService(deps: ShipmentTrackingServiceDeps) {
  const now = deps.now ?? (() => new Date());
  const timeoutMs = deps.timeoutMs ?? PROVIDER_TIMEOUT_MS;
  const report = deps.onError ?? ((message: string, error: unknown) => console.warn(`[shipment-tracking] ${message}`, error instanceof Error ? error.name : typeof error));
  const inFlight = new Map<string, Promise<CacheRecord | null>>();

  async function fetchOutcome(subject: TrackingSubject): Promise<ProviderOutcome> {
    const provider = deps.getProvider(subject.provider);
    if (!provider) return { kind: "unavailable", reason: "http_error" };
    try {
      return await provider.fetchTracking(subject.trackingNumber, { signal: AbortSignal.timeout(timeoutMs) });
    } catch (error) {
      report("provider threw", error);
      return { kind: "unavailable", reason: "network" };
    }
  }

  async function refreshAndStore(subject: TrackingSubject, previous: CacheRecord | null): Promise<CacheRecord> {
    const outcome = await fetchOutcome(subject);
    const at = now();
    let record: CacheRecord;
    if (outcome.kind === "found") record = { lastOutcome: "found", fetchedAt: at, lastGood: { tracking: outcome.tracking, fetchedAt: at } };
    else if (outcome.kind === "not_found") record = { lastOutcome: "not_found", fetchedAt: at };
    else record = { lastOutcome: "unavailable", unavailableReason: outcome.reason, fetchedAt: at, ...(previous?.lastGood ? { lastGood: previous.lastGood } : {}) };
    try {
      await deps.store.save(subject, record, new Date(at.getTime() + CACHE_RETENTION_MS));
    } catch (error) {
      report("cache write failed", error); // the answer is still good; only the next reader pays for a refetch
    }
    return record;
  }

  /** One fetch per shipment at a time within this process. */
  function refreshDeduped(subject: TrackingSubject, previous: CacheRecord | null): Promise<CacheRecord | null> {
    const key = cacheKey(subject);
    const existing = inFlight.get(key);
    if (existing) return existing;
    const promise = refreshAndStore(subject, previous).finally(() => inFlight.delete(key));
    inFlight.set(key, promise);
    return promise;
  }

  async function safeRead(subject: TrackingSubject): Promise<CacheRecord | null> {
    try {
      return await deps.store.read(cacheKey(subject));
    } catch (error) {
      report("cache read failed", error);
      return null;
    }
  }

  return {
    /** The current view; refreshes only when stale. Never throws. */
    async get(subject: TrackingSubject): Promise<ShipmentTrackingView> {
      try {
        const cached = await safeRead(subject);
        if (cached && now().getTime() - cached.fetchedAt.getTime() < freshnessMs(cached)) return viewFromRecord(cached);
        return viewFromRecord(await refreshDeduped(subject, cached));
      } catch (error) {
        report("get failed", error);
        return viewFromRecord(null);
      }
    },

    /**
     * Staff-initiated refresh: bypasses freshness, throttled to one per shipment per minute.
     * Throws only `RateLimitExceededError` (429); a provider failure is an `unavailable` view, as for reads.
     */
    async refresh(subject: TrackingSubject): Promise<ShipmentTrackingView> {
      const at = now();
      let claimed = true;
      try {
        claimed = await deps.store.claimManualRefresh(subject, at, MANUAL_REFRESH_WINDOW_MS);
      } catch (error) {
        report("refresh claim failed", error);
      }
      if (!claimed) throw new RateLimitExceededError(Math.ceil(MANUAL_REFRESH_WINDOW_MS / 1000), "This shipment was refreshed a moment ago. Try again in a minute.");
      try {
        return viewFromRecord(await refreshDeduped(subject, await safeRead(subject)));
      } catch (error) {
        report("refresh failed", error);
        return viewFromRecord(null);
      }
    },
  };
}

export type ShipmentTrackingService = ReturnType<typeof createShipmentTrackingService>;

import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { RateLimitExceededError } from "../../core/rate-limit/enforce-rate-limit";
import { normalizeTrackingBarcode } from "./tracking-barcode";
import type { NormalizedTracking, ProviderOutcome, ShipmentTrackingView, TrackingProvider, UnavailableReason } from "./tracking.types";

export const FRESH_MS = { active: 5 * 60_000, notFound: 60 * 60_000, unavailable: 5 * 60_000 } as const;
export const MANUAL_REFRESH_WINDOW_MS = 60_000;
export const PROVIDER_TIMEOUT_MS = 25_000;
export const CACHE_RETENTION_MS = 30 * 24 * 60 * 60_000;

export interface CacheRecord {
  lastOutcome: "found" | "not_found" | "unavailable";
  unavailableReason?: UnavailableReason;
  /** Completed attempt time. Successful freshness comes from lastGood.fetchedAt. */
  fetchedAt: Date;
  lastGood?: { tracking: NormalizedTracking; fetchedAt: Date };
  deliveredAt?: Date;
}

export interface RefreshLease {
  token: string;
  expiresAt: Date;
}

export interface TrackingCacheStore {
  read(key: string): Promise<CacheRecord | null>;
  claimRefresh(subject: TrackingSubject, previous: CacheRecord | null, lease: RefreshLease, now: Date): Promise<boolean>;
  save(subject: TrackingSubject, lease: RefreshLease, record: CacheRecord, previous: CacheRecord | null): Promise<void>;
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

export const cacheKey = (subject: TrackingSubject) => `${subject.provider}:${normalizeTrackingBarcode(subject.trackingNumber)}`;

function withinWindow(at: Date, now: Date, windowMs: number): boolean {
  return now.getTime() - at.getTime() < windowMs;
}

function needsRefresh(record: CacheRecord | null, now: Date, manual: boolean): boolean {
  if (!record) return true;
  if (record.lastOutcome === "unavailable") {
    if (withinWindow(record.fetchedAt, now, FRESH_MS.unavailable)) return false;
    if (!record.lastGood) return true;
  }
  if (manual) return true;
  // Existing delivered rows were also classified by the adapter's explicit carrier wording.
  if (record.deliveredAt || record.lastGood?.tracking.status === "delivered") return false;
  if (record.lastGood) return !withinWindow(record.lastGood.fetchedAt, now, FRESH_MS.active);
  return !withinWindow(record.fetchedAt, now, FRESH_MS.notFound);
}

export function viewFromRecord(record: CacheRecord | null): ShipmentTrackingView {
  const none: ShipmentTrackingView = { availability: "unavailable", stale: false, fetchedAt: null, status: "unknown", currentDescription: null, events: [] };
  if (!record) return none;
  const good = record.lastGood;
  if (!good) return record.lastOutcome === "not_found" ? { ...none, availability: "not_found", fetchedAt: record.fetchedAt.toISOString() } : none;
  return {
    availability: "ok",
    stale: record.lastOutcome !== "found",
    fetchedAt: good.fetchedAt.toISOString(),
    status: good.tracking.status,
    currentDescription: good.tracking.currentDescription,
    events: good.tracking.events,
  };
}

function resultRecord(outcome: ProviderOutcome, previous: CacheRecord | null, at: Date): CacheRecord {
  const old = previous?.lastGood;
  if (outcome.kind === "found" && (outcome.tracking.events.length > 0 || !old?.tracking.events.length)) {
    const deliveredAt = outcome.tracking.status === "delivered" ? (previous?.deliveredAt ?? at) : undefined;
    return { lastOutcome: "found", fetchedAt: at, lastGood: { tracking: outcome.tracking, fetchedAt: at }, deliveredAt };
  }
  if (outcome.kind === "not_found" && !old) return { lastOutcome: "not_found", fetchedAt: at };
  return {
    lastOutcome: "unavailable",
    fetchedAt: at,
    unavailableReason: outcome.kind === "unavailable" ? outcome.reason : undefined,
    lastGood: old,
    deliveredAt: previous?.deliveredAt,
  };
}

export function createShipmentTrackingService(deps: ShipmentTrackingServiceDeps) {
  const now = deps.now ?? (() => new Date());
  const timeoutMs = deps.timeoutMs ?? PROVIDER_TIMEOUT_MS;
  const report = deps.onError ?? ((message: string) => console.warn(`[shipment-tracking] ${message}`));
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

  async function waitForResult(key: string, previous: CacheRecord | null): Promise<CacheRecord | null> {
    const deadline = performance.now() + timeoutMs + 500;
    let interval = 250;
    for (;;) {
      const record = await deps.store.read(key);
      if (record && record.fetchedAt.getTime() !== previous?.fetchedAt.getTime()) return record;
      const remaining = deadline - performance.now();
      if (remaining <= 0) return previous ? { ...previous, lastOutcome: "unavailable" } : null;
      await delay(Math.min(interval, remaining));
      interval = Math.min(interval * 2, 1_000);
    }
  }

  async function refreshAndStore(subject: TrackingSubject, previous: CacheRecord | null): Promise<CacheRecord | null> {
    const start = now();
    const lease = { token: randomUUID(), expiresAt: new Date(start.getTime() + timeoutMs + 30_000) };
    if (!await deps.store.claimRefresh(subject, previous, lease, start)) {
      return waitForResult(cacheKey(subject), previous);
    }
    const outcome = await fetchOutcome(subject);
    const record = resultRecord(outcome, previous, now());
    await deps.store.save(subject, lease, record, previous);
    return record;
  }

  async function load(subject: TrackingSubject, manual: boolean): Promise<ShipmentTrackingView> {
    const normalized = { ...subject, trackingNumber: normalizeTrackingBarcode(subject.trackingNumber) };
    let cached: CacheRecord | null = null;
    try {
      const key = cacheKey(normalized);
      cached = await deps.store.read(key);
      if (manual && !await deps.store.claimManualRefresh(normalized, now(), MANUAL_REFRESH_WINDOW_MS)) {
        throw new RateLimitExceededError(60, "This shipment was refreshed a moment ago. Try again in a minute.");
      }
      if (!needsRefresh(cached, now(), manual)) return viewFromRecord(cached);

      const pending = inFlight.get(key);
      if (pending) return viewFromRecord(await pending);
      const refresh = refreshAndStore(normalized, cached).finally(() => inFlight.delete(key));
      inFlight.set(key, refresh);
      return viewFromRecord(await refresh);
    } catch (error) {
      if (manual && error instanceof RateLimitExceededError) throw error;
      report("tracking cache operation failed", error);
      return viewFromRecord(cached ? { ...cached, lastOutcome: "unavailable" } : null);
    }
  }

  return {
    get: (subject: TrackingSubject) => load(subject, false),
    refresh: (subject: TrackingSubject) => load(subject, true),
  };
}

export type ShipmentTrackingService = ReturnType<typeof createShipmentTrackingService>;

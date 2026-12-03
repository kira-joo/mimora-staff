import type { TrackingProviderId } from "./tracking-provider-ids";

export type ShipmentStatus = "pending" | "in_transit" | "delivered" | "unknown";

/** One step from a provider. Text is the provider's own, verbatim after trimming (Arabic for Egypt Post). */
export interface TrackingEvent {
  /** The event detail (Egypt Post `itemStatus`, else `mainStatus`). */
  description: string;
  /** The stage heading (Egypt Post `mainStatus`). */
  stage: string | null;
  /** The provider's own step number, uninterpreted; used only to order events that have no parsed time. */
  step: number | null;
  date: string | null;
  time: string | null;
  /** ISO 8601, only when both date and time parsed unambiguously; otherwise null. */
  occurredAt: string | null;
  country: string | null;
  city: string | null;
  location: string | null;
  isCurrent: boolean;
  /** The step is completed/past. It does NOT mean delivered: the current step is not finished, even when it is the delivery. */
  isFinished: boolean;
}

export interface NormalizedTracking {
  status: ShipmentStatus;
  currentDescription: string | null;
  caseText: string | null;
  /** Chronological, oldest first. */
  events: TrackingEvent[];
}

export type UnavailableReason = "configuration" | "timeout" | "rate_limited" | "blocked" | "http_error" | "malformed" | "network";

export type ProviderOutcome = { kind: "found"; tracking: NormalizedTracking } | { kind: "not_found" } | { kind: "unavailable"; reason: UnavailableReason };

export interface TrackingProvider {
  id: TrackingProviderId;
  label: string;
  fetchTracking(trackingNumber: string, opts: { signal: AbortSignal }): Promise<ProviderOutcome>;
}

/** The wire shape of both GET endpoints (`ShipmentTrackingResponse` in the shared contract). */
export interface ShipmentTrackingView {
  availability: "ok" | "not_found" | "unavailable";
  stale: boolean;
  fetchedAt: string | null;
  status: ShipmentStatus;
  currentDescription: string | null;
  events: TrackingEvent[];
}

export interface ShipmentTrackingResponse {
  shipment: null | {
    carrier: { key: string; name: string; logoUrl: string | null; integration: "link" | "api" };
    trackingNumber: string;
    trackingUrl: string | null;
    tracking: ShipmentTrackingView | null;
  };
}

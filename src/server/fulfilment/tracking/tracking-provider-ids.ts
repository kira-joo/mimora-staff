/**
 * The code-defined tracking providers a carrier may be bound to. Kept free of any server import so the pure carrier
 * validation (`carrier-tracking.ts`) and the settings form can both use it; the adapters themselves live in
 * `provider-registry.ts`. Adding a provider means adding its id here AND an adapter there — the registry's type
 * demands both.
 */
export const TRACKING_PROVIDER_IDS = ["egypt-post"] as const;
export type TrackingProviderId = (typeof TRACKING_PROVIDER_IDS)[number];

export const TRACKING_PROVIDER_LABELS: Record<TrackingProviderId, string> = {
  "egypt-post": "Egypt Post",
};

export const isTrackingProviderId = (value: unknown): value is TrackingProviderId => typeof value === "string" && (TRACKING_PROVIDER_IDS as readonly string[]).includes(value);

import { createEgyptPostProvider } from "./egypt-post.adapter";
import { isTrackingProviderId, type TrackingProviderId } from "./tracking-provider-ids";
import type { TrackingProvider } from "./tracking.types";

/** Code-defined adapters. The record type makes a provider id without an adapter a compile error. */
const REGISTRY: Record<TrackingProviderId, () => TrackingProvider> = {
  "egypt-post": () => createEgyptPostProvider(),
};

const instances = new Map<TrackingProviderId, TrackingProvider>();

export function getTrackingProvider(id: string): TrackingProvider | undefined {
  if (!isTrackingProviderId(id)) return undefined;
  let provider = instances.get(id);
  if (!provider) {
    provider = REGISTRY[id]();
    instances.set(id, provider);
  }
  return provider;
}

import type { OrderSchema } from "../../commerce/order.schema";
import { getTrackingProvider } from "./provider-registry";
import { createRepositoryCacheStore } from "./shipment-tracking-cache-store";
import { createShipmentTrackingService, type ShipmentTrackingService } from "./shipment-tracking-service";
import type { ShipmentTrackingResponse } from "./tracking.types";

/** The process-wide service: real cache store, real provider registry and bounded upstream timeout. */
export const shipmentTrackingService: ShipmentTrackingService = createShipmentTrackingService({ store: createRepositoryCacheStore(), getProvider: getTrackingProvider });

/**
 * The wire response for an order: its frozen carrier snapshot plus, for an "api" carrier, the shared tracking view.
 * `shipment: null` when no tracking was entered. A "link" carrier (or an "api" one whose provider is gone) returns the
 * link and `tracking: null`. Provider trouble never raises — it is `availability: "unavailable"`.
 */
export async function buildShipmentResponse(order: Pick<OrderSchema, "tracking">, options: { refresh?: boolean; service?: ShipmentTrackingService } = {}): Promise<ShipmentTrackingResponse> {
  const snapshot = order.tracking;
  if (!snapshot) return { shipment: null };
  const service = options.service ?? shipmentTrackingService;
  const integration = snapshot.integration === "api" && snapshot.provider ? "api" : "link";

  let tracking = null;
  if (integration === "api" && snapshot.provider) {
    const subject = { provider: snapshot.provider, trackingNumber: snapshot.trackingNumber };
    tracking = options.refresh ? await service.refresh(subject) : await service.get(subject);
  }
  return {
    shipment: {
      carrier: { key: snapshot.carrierKey, name: snapshot.carrierName, logoUrl: snapshot.logoUrl ?? null, integration },
      trackingNumber: snapshot.trackingNumber,
      trackingUrl: snapshot.url || null,
      tracking,
    },
  };
}

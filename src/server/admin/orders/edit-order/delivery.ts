import { ConflictError } from "@kira-joo/backend-toolkit-core";
import { resolveLocalized } from "@kira-joo/toolkit-common";
import type { OrderSchema } from "../../../commerce/order.schema";
import { storeTimeZone } from "../../../core/config/store-timezone";
import { deliveryZoneRepository, fulfilmentSettingsRepository } from "../../../core/repositories";
import { resolveShipping } from "../../../engines/shipping/resolve-shipping";
import { loadOperatingSchedule } from "../../../fulfilment/load-operating-schedule";
import type { OrderEditAddressDto } from "../../dto/edit-order.dto";

export async function loadEditFulfilment(mode: OrderSchema["fulfilment"]["mode"]) {
  const settings = await fulfilmentSettingsRepository.findOne({ where: {}, lean: true, skipThrowError: true });
  const zones = mode === "DELIVERY" && settings?.shippingFeeMode === "BY_ZONE"
    ? await deliveryZoneRepository.findAll({ where: { active: true }, lean: true })
    : [];
  return { settings, zones };
}

type FulfilmentSetup = Awaited<ReturnType<typeof loadEditFulfilment>>;

type EditZone = FulfilmentSetup["zones"][number];

/**
 * The one call to the shipping engine both editors make: the fee, lead time, promised window and minimum for a mode
 * and (for a zone-priced store) one zone, as of `now`. Delivery and pickup are always treated as enabled — the order
 * is already accepted, and a later switch-off of a mode must not stop staff correcting it.
 */
export async function resolveEditShipping(input: { mode: OrderSchema["fulfilment"]["mode"]; settings: NonNullable<FulfilmentSetup["settings"]>; zone?: EditZone; now: Date; maxDaysAhead: number }) {
  const { mode, settings, zone: selectedZone, now, maxDaysAhead } = input;
  return resolveShipping({
    mode,
    zoneName: selectedZone?.name.en,
    zones: selectedZone ? [{
      zone: selectedZone.name.en, fee: selectedZone.fee, estimatedDays: selectedZone.leadDays,
      estimatedDaysMin: selectedZone.leadDaysMin ?? undefined, minimumOrder: selectedZone.minimumOrder,
    }] : [],
    deliveryEnabled: true,
    pickupEnabled: true,
    shippingFeeMode: settings.shippingFeeMode,
    flatShippingFee: settings.flatShippingFee,
    defaultDispatchLeadDays: settings.defaultDispatchLeadDays,
    cutoffTime: settings.cutoffTime,
    placedAt: now,
    timeZone: storeTimeZone(),
    operatingHours: await loadOperatingSchedule(),
    maxDaysAhead,
    shippingDays: settings.shippingDays ?? undefined,
    storeWideOrderMinimum: settings.orderMinimum,
  });
}

export function currentDeliveryZone(order: OrderSchema, zones: FulfilmentSetup["zones"]) {
  const old = order.fulfilment;
  // A name staff typed for this order is not a saved zone, even when one is spelled the same.
  if (old.zoneCustom) return undefined;
  if (old.zoneId) return zones.find((zone) => String(zone._id) === String(old.zoneId));
  const candidates = zones.filter((zone) => [zone.name.en, zone.name.ar].includes(old.zone ?? old.addressSnapshot?.governorate ?? ""));
  return candidates.length === 1 ? candidates[0] : undefined;
}

/**
 * `freezeDates`: the order has already left (SHIPPED, IN_TRANSIT, DELIVERED, COLLECTED) or was cancelled. Its promised
 * dates are history — a zone change then still re-prices the delivery, but never re-dates `dispatchBy` /
 * `promisedWindow`.
 */
export async function priceEditFulfilment(order: OrderSchema, address: OrderEditAddressDto | undefined, now: Date, locale: "ar" | "en", options: { freezeDates?: boolean } = {}) {
  const { settings, zones } = await loadEditFulfilment(order.fulfilment.mode);
  if (!settings) throw new ConflictError("Configure fulfilment before changing order prices or delivery.");
  const old = order.fulfilment;
  const mode = old.mode;
  if (address && mode !== "DELIVERY") throw new ConflictError("Pickup orders have no delivery address.");
  const selectedZone = address?.zoneId ? zones.find((zone) => String(zone._id) === address.zoneId) : currentDeliveryZone(order, zones);
  if (address?.zoneId && !selectedZone) throw new ConflictError("Select an available delivery zone.");
  if (mode === "DELIVERY" && settings.shippingFeeMode === "BY_ZONE" && !selectedZone) {
    throw new ConflictError("Select an available delivery zone for this order.");
  }

  const zoneChanged = mode === "DELIVERY" && Boolean(selectedZone) && String(selectedZone?._id) !== String(currentDeliveryZone(order, zones)?._id);
  const shipping = await resolveEditShipping({ mode, settings, zone: selectedZone, now, maxDaysAhead: zoneChanged ? settings.maxDaysAhead : Number.MAX_SAFE_INTEGER });
  if (!shipping.resolvable) throw new ConflictError("A delivery or pickup estimate could not be calculated.");

  const fulfilment = { ...old };
  if (address) {
    const { recipientName, phone, addressLine1, addressLine2, city, governorate, postalCode } = address;
    fulfilment.addressSnapshot = {
      recipientName, phone, addressLine1, addressLine2, city, postalCode,
      governorate: selectedZone ? resolveLocalized(selectedZone.name, locale) : governorate,
    };
  }
  if (mode === "DELIVERY") {
    fulfilment.zone = selectedZone ? resolveLocalized(selectedZone.name, locale) : undefined;
    fulfilment.zoneId = selectedZone?._id;
    delete fulfilment.zoneCustom;
  }
  if (zoneChanged && !options.freezeDates) {
    fulfilment.dispatchBy = shipping.dispatchBy;
    fulfilment.promisedWindow = shipping.promisedWindow;
  }
  return { fulfilment, shipping };
}

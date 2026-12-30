import { ConflictError } from "@kira-joo/backend-toolkit-core";
import { ZERO, resolveLocalized, toMoney, type Money } from "@kira-joo/toolkit-common";
import type { OrderSchema } from "../../../commerce/order.schema";
import { pickupLocationRepository } from "../../../core/repositories";
import { currentDeliveryZone, loadEditFulfilment, resolveEditShipping } from "../edit-order/delivery";
import type { AdminOrderDraft, DraftAddress } from "./admin-edit.types";

type Fulfilment = OrderSchema["fulfilment"];
type Mode = Fulfilment["mode"];

/**
 * Statuses that only exist for one fulfilment mode: the order has already been shipped (or is in transit or
 * delivered), or is ready for / collected from pickup. Switching the mode there would leave the status meaningless.
 * Every other status — including CANCELLED — can change mode.
 */
const MODE_LOCKED: readonly OrderSchema["status"][] = ["SHIPPED", "IN_TRANSIT", "DELIVERED", "READY_FOR_PICKUP", "COLLECTED"];
export const modeChangeAllowed = (status: OrderSchema["status"]): boolean => !MODE_LOCKED.includes(status);

export interface FulfilmentPlan {
  /** The fulfilment block the order carries after the edit, without the fee (pricing decides what is finally charged: a promotion may waive it). */
  fulfilment: Omit<Fulfilment, "fee">;
  /** The delivery fee before any promotion: the override if staff typed one, else the shipping engine's fee. */
  fee: Money;
  /** True when `fee` is not what the shipping engine would charge for this zone — staff set it by hand. */
  feeOverridden: boolean;
  engineFee?: Money;
  orderMinimum?: Money;
  modeChanged: boolean;
  zoneChanged: boolean;
}

/** The fee the shipping engine charges for the order's current mode and zone, or `undefined` when it cannot be derived (a zone that no longer exists). */
export function currentEngineFee(order: OrderSchema, setup: Awaited<ReturnType<typeof loadEditFulfilment>>): Money | undefined {
  if (order.fulfilment.mode === "PICKUP") return ZERO;
  if (setup.settings?.shippingFeeMode === "BY_ZONE") return currentDeliveryZone(order, setup.zones)?.fee;
  return setup.settings?.flatShippingFee ?? ZERO;
}

const compact = <T extends object>(value: T): T => Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T;

const addressOf = (given: DraftAddress, governorate: string) => compact({
  recipientName: given.recipientName, phone: given.phone, addressLine1: given.addressLine1, addressLine2: given.addressLine2 || undefined,
  city: given.city, governorate, postalCode: given.postalCode || undefined,
});

/**
 * Where and how the edited order is delivered, and what that costs.
 *
 * The fee is the shipping engine's own (`resolveEditShipping`, the same call the original editor makes) unless staff
 * typed one. Dates (`dispatchBy`, `promisedWindow`) are re-derived only while the order still holds its stock and only
 * when the zone or the mode actually changed — otherwise they are history and stay exactly as they were. Pickup is
 * free, and a mode change needs a status that exists for the new mode (`modeChangeAllowed`).
 *
 * A custom delivery (`draft.customZone`) is a name and a fee staff typed for this order: no zone to price or date it by.
 * The address keeps the governorate staff gave (a method such as "Uber" is not one), the promise the customer already
 * has is left alone, and only the store-wide minimum applies.
 */
export async function planFulfilment(input: { order: OrderSchema; draft: AdminOrderDraft["fulfilment"]; locale: "ar" | "en"; now: Date; holdsStock: boolean }): Promise<FulfilmentPlan> {
  const { order, draft, locale, now, holdsStock } = input;
  const old = order.fulfilment;
  const target: Mode = draft.mode;
  const modeChanged = target !== old.mode;
  if (modeChanged && !modeChangeAllowed(order.status)) {
    throw new ConflictError(`The fulfilment mode cannot be changed while the order is ${order.status}.`);
  }
  const { settings, zones } = await loadEditFulfilment(target);
  if (!settings) throw new ConflictError("Configure fulfilment before changing order prices or delivery.");

  const instructions = draft.deliveryInstructions === undefined ? old.deliveryInstructions : draft.deliveryInstructions.trim() || undefined;
  const override = draft.shippingFeeOverride === undefined || draft.shippingFeeOverride === null ? undefined : toMoney(draft.shippingFeeOverride);

  if (target === "PICKUP") {
    let pickupLocationSnapshot = modeChanged ? undefined : old.pickupLocationSnapshot;
    if (draft.pickupLocationId) {
      const location = await pickupLocationRepository.findOne({ where: { _id: draft.pickupLocationId }, skipThrowError: true, lean: true });
      if (!location || !location.active) throw new ConflictError("Select an available pickup location.");
      pickupLocationSnapshot = { name: resolveLocalized(location.name, locale), address: resolveLocalized(location.address, locale), phone: location.phone };
    }
    if (!pickupLocationSnapshot) throw new ConflictError("Select a pickup location.");
    const shipping = await resolveEditShipping({ mode: "PICKUP", settings, now, maxDaysAhead: modeChanged ? settings.maxDaysAhead : Number.MAX_SAFE_INTEGER });
    if (!shipping.resolvable) throw new ConflictError("A delivery or pickup estimate could not be calculated.");
    const redate = holdsStock && modeChanged;
    return {
      fulfilment: compact({
        mode: "PICKUP" as const, pickupLocationSnapshot, deliveryInstructions: instructions,
        dispatchBy: redate ? shipping.dispatchBy : old.dispatchBy, promisedWindow: redate ? shipping.promisedWindow : old.promisedWindow,
      }),
      fee: ZERO, feeOverridden: false, engineFee: ZERO, orderMinimum: shipping.orderMinimum, modeChanged, zoneChanged: false,
    };
  }

  // DELIVERY
  const given = draft.address;
  if (!given && (modeChanged || !old.addressSnapshot)) throw new ConflictError("A delivery address is required.");
  if (draft.customZone) {
    if (draft.zoneId) throw new ConflictError("Choose a saved delivery zone or a custom delivery, not both.");
    if (override === undefined) throw new ConflictError("Set the delivery fee for a custom delivery.");
    const addressSnapshot = given ? addressOf(given, given.governorate) : old.addressSnapshot!;
    // A pickup order that becomes a custom delivery: the store's own dispatch time still applies, but no zone says when it would arrive, so no window is promised.
    const redate = holdsStock && modeChanged;
    const shipping = redate ? await resolveEditShipping({ mode: "DELIVERY", settings: { ...settings, shippingFeeMode: "FLAT" }, now, maxDaysAhead: Number.MAX_SAFE_INTEGER }) : undefined;
    return {
      fulfilment: compact({
        mode: "DELIVERY" as const, addressSnapshot, zone: draft.customZone, zoneCustom: true, deliveryInstructions: instructions,
        dispatchBy: shipping?.resolvable ? shipping.dispatchBy : old.dispatchBy, promisedWindow: redate ? undefined : old.promisedWindow, promiseFromConfirmation: modeChanged ? undefined : old.promiseFromConfirmation,
      }),
      fee: override, feeOverridden: true, orderMinimum: settings.orderMinimum, modeChanged, zoneChanged: !old.zoneCustom || old.zone !== draft.customZone,
    };
  }
  const currentZone = modeChanged ? undefined : currentDeliveryZone(order, zones);
  const byZone = settings.shippingFeeMode === "BY_ZONE";
  let zone: (typeof zones)[number] | undefined;
  let keepStoredZone = false;
  if (byZone) {
    if (draft.zoneId) {
      zone = zones.find((candidate) => String(candidate._id) === draft.zoneId);
      // The console echoing back the order's own, since deactivated, zone is not a request to move it.
      if (!zone && !modeChanged && String(old.zoneId) === draft.zoneId) keepStoredZone = true;
      else if (!zone) throw new ConflictError("Select an available delivery zone.");
    } else if (currentZone) {
      zone = currentZone;
    } else if (!modeChanged) {
      // The zone the order was placed in has since been deactivated or removed, or the order has a custom delivery: keep the order's own zone and fee as they are.
      keepStoredZone = true;
    } else {
      throw new ConflictError("Select an available delivery zone for this order.");
    }
  }
  const zoneChanged = Boolean(zone) && String(zone?._id) !== String(currentZone?._id);

  const addressSnapshot = given ? addressOf(given, zone ? resolveLocalized(zone.name, locale) : given.governorate) : old.addressSnapshot!;

  let engineFee: Money | undefined;
  let orderMinimum: Money | undefined;
  let dates: { dispatchBy?: Date; promisedWindow?: { from: Date; to: Date } } = { dispatchBy: old.dispatchBy, promisedWindow: old.promisedWindow };
  if (!keepStoredZone) {
    const shipping = await resolveEditShipping({ mode: "DELIVERY", settings, zone, now, maxDaysAhead: zoneChanged || modeChanged ? settings.maxDaysAhead : Number.MAX_SAFE_INTEGER });
    if (!shipping.resolvable) throw new ConflictError("A delivery or pickup estimate could not be calculated.");
    engineFee = shipping.fee;
    orderMinimum = shipping.orderMinimum;
    if (holdsStock && (zoneChanged || modeChanged)) dates = { dispatchBy: shipping.dispatchBy, promisedWindow: shipping.promisedWindow };
  }
  const fee = override ?? engineFee ?? old.fee;
  return {
    fulfilment: compact({
      mode: "DELIVERY" as const, addressSnapshot,
      zone: keepStoredZone ? old.zone : zone ? resolveLocalized(zone.name, locale) : undefined,
      zoneId: keepStoredZone ? old.zoneId : zone?._id,
      zoneCustom: keepStoredZone ? old.zoneCustom : undefined,
      deliveryInstructions: instructions, ...dates,
      // A delivery estimate counts from confirmation, which can still happen only for an order that is still PLACED.
      promiseFromConfirmation: modeChanged ? (order.status === "PLACED" ? true : undefined) : old.promiseFromConfirmation,
    }),
    fee, feeOverridden: engineFee === undefined ? true : !fee.equals(engineFee), engineFee, orderMinimum, modeChanged, zoneChanged,
  };
}

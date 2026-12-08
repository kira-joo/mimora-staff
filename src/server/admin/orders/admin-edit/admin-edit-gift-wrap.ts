import { ConflictError } from "@kira-joo/backend-toolkit-core";
import { roundMoney, toMoney, type Money } from "@kira-joo/toolkit-common";
import type { OrderSchema } from "../../../commerce/order.schema";
import { resolveGiftWrap, type GiftWrapSettings } from "../../../engines/gift-wrap/resolve-gift-wrap";
import type { AdminOrderDraft } from "./admin-edit.types";

export interface GiftWrapCharge {
  fee: Money;
  quantity: number;
  unitFee: Money;
}

/** The order's gift wrap as a charge, whether it was placed with the quantity and unit fee recorded or (legacy) with the fee alone. */
export function giftWrapCharge(existing: OrderSchema["giftWrap"]): GiftWrapCharge | undefined {
  if (!existing) return undefined;
  const quantity = existing.quantity ?? 1;
  return { fee: existing.fee, quantity, unitFee: existing.unitFee ?? roundMoney(existing.fee.div(quantity)) };
}

/**
 * Gift wrap is independent of the products: it has its own quantity and unit fee, and changing the items never
 * changes it. Quantity 0 (or `null`) removes it; an omitted draft value keeps it.
 *
 * Unit fee, in order: the staff override, then — only when the quantity is changing or the wrap is being added — the
 * live settings fee, then what the order already recorded. A wrap whose quantity is NOT changing keeps the fee it was
 * sold at, so a later change to the settings fee never silently re-prices an unrelated edit.
 */
export function planGiftWrap(input: { existing: OrderSchema["giftWrap"]; draft: AdminOrderDraft["giftWrap"]; settings: GiftWrapSettings }): GiftWrapCharge | undefined {
  const { existing, draft, settings } = input;
  const current = giftWrapCharge(existing);
  if (draft === undefined) return current;
  if (draft === null || draft.quantity === 0) return undefined;

  const quantity = draft.quantity;
  const override = draft.unitFeeOverride === undefined ? undefined : toMoney(draft.unitFeeOverride);
  if (current && quantity === current.quantity && override === undefined) return current;

  const settingsFee = resolveGiftWrap(settings, true).fee;
  const unitFee = override ?? settingsFee ?? current?.unitFee;
  if (!unitFee) throw new ConflictError("Gift wrap is not set up in Settings. Enter a unit fee for it.");
  return { fee: roundMoney(unitFee.mul(quantity)), quantity, unitFee };
}

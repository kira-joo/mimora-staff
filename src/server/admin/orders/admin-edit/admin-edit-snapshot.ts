import { ZERO, type Money } from "@kira-joo/toolkit-common";
import type { OrderLineSchema, OrderSchema } from "../../../commerce/order.schema";
import type { WithTimestamps } from "../../../core/with-timestamps";
import { isCustomLine } from "../../../commerce/is-custom-line";
import { paymentSummary } from "../../../engines/payment-policy/payment-policy";
import { amount, hash } from "../edit-order/edit-order-shared";
import type { GiftWrapCharge } from "./admin-edit-gift-wrap";
import { giftWrapCharge } from "./admin-edit-gift-wrap";
import type { AdminOrderDraft, DraftLine, DiscountSource, OrderSnapshot, PaymentPicture, SnapshotLine } from "./admin-edit.types";

/** Everything the editor can change, in one place, whether it describes the order as it is or as the edit would leave it. */
export interface EditState {
  lines: Array<{
    lineId?: string; kind: "CATALOG" | "CUSTOM"; customName?: { ar?: string; en?: string };
    variantId?: string; productId?: string; sku?: string; productName: string; variantDescription: string; imageUrl?: string; imagePublicId?: string;
    quantity: number; unitPrice: Money; priceOverridden: boolean; lineDiscount: Money; lineTotal: Money; note?: string;
  }>;
  subtotal: Money;
  discount: Money;
  discountSource: DiscountSource;
  tax: Money;
  total: Money;
  shippingFee: Money;
  shippingFeeOverridden: boolean;
  giftWrap?: GiftWrapCharge;
  taxMode: "INCLUDED" | "ADDED";
  guestName?: string;
  guestPhone?: string;
  guestEmail?: string;
  notes?: string;
  giftMessage?: string;
  fulfilment: Omit<OrderSchema["fulfilment"], "fee">;
  pickupLocationId?: string;
}

const money = (value: Money) => value.toFixed(2);

export function discountSourceOf(order: Pick<OrderSchema, "appliedPromotion" | "manualDiscount" | "discount">): DiscountSource {
  if (order.appliedPromotion) return { kind: "PROMOTION", code: order.appliedPromotion.code ?? order.appliedPromotion.name.en };
  if (order.manualDiscount) return { kind: "MANUAL", ...(order.manualDiscount.reason ? { reason: order.manualDiscount.reason } : {}) };
  return order.discount?.greaterThan(ZERO) ? { kind: "MANUAL" } : { kind: "NONE" };
}

export function stateOfOrder(order: OrderSchema, lines: OrderLineSchema[], extra: { engineFee?: Money; pickupLocationId?: string }): EditState {
  const { fee, ...fulfilment } = order.fulfilment;
  return {
    lines: lines.map((line) => ({
      lineId: String(line._id), kind: isCustomLine(line) ? "CUSTOM" : "CATALOG", customName: isCustomLine(line) ? line.customName : undefined,
      variantId: line.variantId ? String(line.variantId) : undefined, productId: line.productId ? String(line.productId) : undefined, sku: line.sku,
      productName: line.productName, variantDescription: line.variantDescription, imageUrl: line.imageUrl, imagePublicId: line.imagePublicId, quantity: line.quantity, unitPrice: line.unitPrice,
      priceOverridden: line.priceOverridden ?? false, lineDiscount: line.lineDiscount ?? ZERO, lineTotal: line.lineTotal, note: line.note,
    })),
    subtotal: order.subtotal, discount: order.discount ?? ZERO, discountSource: discountSourceOf(order), tax: order.tax ?? ZERO, total: order.total,
    shippingFee: fee, shippingFeeOverridden: extra.engineFee === undefined ? true : !fee.equals(extra.engineFee),
    giftWrap: giftWrapCharge(order.giftWrap), taxMode: order.invoiceSnapshot?.tax.mode ?? "ADDED",
    guestName: order.guestName, guestPhone: order.guestPhone, guestEmail: order.guestEmail, notes: order.notes, giftMessage: order.giftMessage,
    fulfilment, pickupLocationId: extra.pickupLocationId,
  };
}

const compact = <T extends object>(value: T): T => Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T;

export function snapshotOf(state: EditState, catalogPrice: (variantId: string) => Money | undefined): OrderSnapshot {
  const { fulfilment } = state;
  const lines: SnapshotLine[] = state.lines.map((line) => {
    const catalog = line.kind === "CUSTOM" || !line.variantId ? undefined : catalogPrice(line.variantId);
    return compact({
      lineId: line.lineId, kind: line.kind, customName: line.customName, variantId: line.variantId, productId: line.productId, sku: line.sku, productName: line.productName, variantDescription: line.variantDescription,
      imageUrl: line.imageUrl, quantity: line.quantity, unitPrice: money(line.unitPrice), catalogUnitPrice: catalog ? money(catalog) : undefined,
      priceOverridden: line.priceOverridden, lineDiscount: money(line.lineDiscount), lineTotal: money(line.lineTotal), note: line.note,
    });
  });
  return {
    lines, subtotal: money(state.subtotal), discount: money(state.discount), discountSource: state.discountSource,
    shippingFee: money(state.shippingFee), shippingFeeOverridden: state.shippingFeeOverridden,
    giftWrap: state.giftWrap ? { quantity: state.giftWrap.quantity, unitFee: money(state.giftWrap.unitFee), fee: money(state.giftWrap.fee) } : null,
    tax: money(state.tax), taxMode: state.taxMode, total: money(state.total),
    contact: compact({ name: state.guestName, phone: state.guestPhone, email: state.guestEmail }),
    fulfilment: compact({
      mode: fulfilment.mode,
      address: fulfilment.addressSnapshot ? compact({ ...fulfilment.addressSnapshot }) : undefined,
      zoneId: fulfilment.zoneId ? String(fulfilment.zoneId) : undefined, zone: fulfilment.zone, zoneCustom: fulfilment.zoneCustom || undefined,
      pickupLocation: fulfilment.pickupLocationSnapshot ? compact({ id: state.pickupLocationId, ...fulfilment.pickupLocationSnapshot }) : undefined,
      deliveryInstructions: fulfilment.deliveryInstructions,
    }),
    ...(state.giftMessage ? { giftMessage: state.giftMessage } : {}),
    notes: state.notes ?? "",
  };
}

/** The order as it stands, in draft form — what the console starts from. Discount is KEEP; an override appears only where the stored value differs from what the engine would give. */
export function draftOf(state: EditState, shippingFeeEngine: { override: boolean; fee: Money }): AdminOrderDraft {
  const { fulfilment } = state;
  return {
    lines: state.lines.map((line): DraftLine => line.kind === "CUSTOM"
      ? compact({
        kind: "CUSTOM" as const, lineId: line.lineId, name: line.customName ?? { en: line.productName }, unitPrice: money(line.unitPrice), quantity: line.quantity,
        description: line.variantDescription || undefined, note: line.note,
        image: line.imageUrl ? compact({ url: line.imageUrl, publicId: line.imagePublicId }) : undefined,
      })
      : compact({
        lineId: line.lineId, variantId: line.variantId!, quantity: line.quantity,
        unitPrice: line.priceOverridden ? money(line.unitPrice) : undefined, note: line.note,
      })),
    contact: compact({ name: state.guestName, phone: state.guestPhone, email: state.guestEmail }),
    fulfilment: compact({
      mode: fulfilment.mode,
      address: fulfilment.addressSnapshot ? compact({ ...fulfilment.addressSnapshot }) : undefined,
      zoneId: fulfilment.zoneId ? String(fulfilment.zoneId) : undefined,
      customZone: fulfilment.zoneCustom ? fulfilment.zone : undefined,
      pickupLocationId: state.pickupLocationId,
      shippingFeeOverride: shippingFeeEngine.override ? money(shippingFeeEngine.fee) : undefined,
      deliveryInstructions: fulfilment.deliveryInstructions,
    }),
    giftWrap: state.giftWrap ? { quantity: state.giftWrap.quantity } : null,
    discount: { kind: "KEEP" },
    ...(state.giftMessage ? { giftMessage: state.giftMessage } : {}),
    notes: state.notes ?? "",
  };
}

export function paymentPicture(order: Pick<OrderSchema, "total" | "payment" | "refundedTotal">, status: string): PaymentPicture {
  const received = amount(order.payment.amountReceived);
  const summary = paymentSummary({ total: order.total, amountReceived: received });
  return {
    paymentStatus: status, amountReceived: money(received), refundedTotal: money(amount(order.refundedTotal)),
    remainingBalance: money(summary.remainingBalance), overpaid: money(summary.overpaid),
  };
}

/**
 * The version of the order an edit was made against. Everything the editor can change goes in, and so does everything
 * that money and stock depend on (payment status, verified amount, refunds, the line set), so an edit prepared against
 * an older state can never be saved over a newer one.
 */
export function revisionOf(order: OrderSchema, lines: OrderLineSchema[]): string {
  const { updatedAt } = order as WithTimestamps<OrderSchema>;
  const { fee, ...fulfilment } = order.fulfilment;
  return hash([
    "admin-edit", String(order._id), updatedAt, order.timeline.length, order.status, order.payment.status, amount(order.payment.amountReceived).toFixed(2),
    amount(order.refundedTotal).toFixed(2), order.subtotal.toFixed(2), (order.discount ?? ZERO).toFixed(2), (order.tax ?? ZERO).toFixed(2), order.total.toFixed(2), fee.toFixed(2),
    order.guestName ?? null, order.guestPhone ?? null, order.guestEmail ?? null, order.notes ?? null, order.giftMessage ?? null,
    order.giftWrap ? [order.giftWrap.fee.toFixed(2), order.giftWrap.quantity ?? null, order.giftWrap.unitFee?.toFixed(2) ?? null] : null,
    order.appliedPromotion ? String(order.appliedPromotion.promotionId) : null, order.manualDiscount ? order.manualDiscount.amount.toFixed(2) : null,
    { ...fulfilment, zoneId: fulfilment.zoneId ? String(fulfilment.zoneId) : null },
    lines.map((line) => [String(line._id), String(line.variantId), line.sku, line.quantity, line.unitPrice.toFixed(2), line.note ?? null, line.priceOverridden ?? false,
      ...(isCustomLine(line) ? [line.kind, line.productName, line.customName?.ar ?? null, line.customName?.en ?? null, line.variantDescription, line.imageUrl ?? null] : [])]),
  ]);
}

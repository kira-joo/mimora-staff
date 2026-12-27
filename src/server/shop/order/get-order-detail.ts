import { readOrderLines } from "../../commerce/read-order-lines";
import { SortOrder } from "@kira-joo/toolkit-common";
import { fulfilmentSettingsRepository, paymentProofRepository, variantRepository } from "../../core/repositories";
import { resolveMissingLineImages } from "../../admin/orders/resolve-line-products";
import { isCustomLine } from "../../commerce/is-custom-line";
import { canCustomerCancel } from "../../engines/order-state/order-state-machine";
import { orderOwnerFilter, type OrderOwner } from "./order-access";
import { buildPaymentView } from "./payment-view";
import { buildTimelineView } from "./timeline-view";
import type { OrderDetailView } from "./order.types";

export type GetOrderDetailInput = OrderOwner & {
  orderNumber: string;
  now: Date;
};

/**
 * Retrieves full order detail for `GET /api/shop/orders/[orderNumber]`.
 *
 * Returns the order with all lines, fulfilment snapshot, payment status, and
 * `canCancel` flag derived from current status + time window.
 *
 * Works for a customer's order and a guest's (`guestOrderId`). Throws
 * NotFoundError if the order doesn't exist or isn't this owner's — never
 * reveal another owner's order.
 */
export async function getOrderDetail(input: GetOrderDetailInput): Promise<OrderDetailView> {
  const { orderNumber, now } = input;

  const { order, lines } = await readOrderLines(orderOwnerFilter(input, orderNumber));

  // Lines placed before productId was snapshotted: resolve it from their variant (one query, only when needed).
  const unresolved = lines.filter((line) => !line.productId && !isCustomLine(line) && line.variantId).map((line) => line.variantId!.toString());
  const productIdByVariant = new Map<string, string>();
  if (unresolved.length > 0) {
    const variants = await variantRepository.findByIds(unresolved);
    for (const variant of variants) productIdByVariant.set(variant._id.toString(), variant.productId.toString());
  }

  // The line's own image snapshot, else the product's current image (one batched read, none when every line has a snapshot).
  const lineImages = await resolveMissingLineImages(lines);

  // Derive canCancel — requires fulfilment settings for the time window
  const fulfilmentSettings = await fulfilmentSettingsRepository.findOne({ where: {}, skipThrowError: true });
  const cancelWindowMinutes = fulfilmentSettings?.customerCancelWindowMinutes ?? 30;

  // A stamped order shows its proof history (amounts only — never the receipt); a legacy order shows none.
  const proofs = order.payment.policy
    ? await paymentProofRepository.findAll({ where: { orderId: order._id }, sort: { field: "submittedAt", order: SortOrder.ASC } })
    : [];

  const canCancel = canCustomerCancel(order.status, order.placedAt, now, cancelWindowMinutes, order.customerCancelUntil);

  return {
    orderId: order._id.toString(),
    orderNumber: order.orderNumber,
    placedAt: order.placedAt,
    status: order.status,
    paymentStatus: order.payment.status,
    lines: lines.map((line) => ({
      orderLineId: line._id.toString(),
      lineNumber: line.lineNumber,
      // A custom item has no variant, product or SKU: the contract fields stay present but empty, and `kind` says why.
      ...(isCustomLine(line) ? { kind: "CUSTOM" as const, ...(line.customName ? { customName: line.customName } : {}) } : {}),
      variantId: line.variantId?.toString() ?? "",
      // Snapshotted since 2026-10-20; older lines resolve through their variant.
      productId: line.productId?.toString() ?? (line.variantId ? productIdByVariant.get(line.variantId.toString()) : undefined) ?? null,
      sku: line.sku ?? "",
      productName: line.productName,
      variantDescription: line.variantDescription,
      quantity: line.quantity,
      unitPrice: line.unitPrice,
      lineTotal: line.lineTotal,
      ...(line.note ? { note: line.note } : {}),
      // `lineImages` never holds a custom line (it has no product to look up), so its picture is its own or none.
      ...((line.imageUrl || lineImages.get(line.lineNumber)) ? { imageUrl: line.imageUrl || lineImages.get(line.lineNumber) } : {}),
    })),
    subtotal: order.subtotal,
    discount: order.discount,
    tax: order.tax,
    ...(order.giftWrap ? { giftWrap: { fee: order.giftWrap.fee, quantity: order.giftWrap.quantity, unitFee: order.giftWrap.unitFee } } : {}),
    total: order.total,
    ...(order.giftMessage ? { giftMessage: order.giftMessage } : {}),
    fulfilment: {
      mode: order.fulfilment.mode,
      fee: order.fulfilment.fee,
      zone: order.fulfilment.zone,
      ...(order.fulfilment.deliveryInstructions ? { deliveryInstructions: order.fulfilment.deliveryInstructions } : {}),
      dispatchBy: order.fulfilment.dispatchBy,
      promisedWindow: order.fulfilment.promisedWindow,
      addressSnapshot: order.fulfilment.addressSnapshot,
      pickupLocationSnapshot: order.fulfilment.pickupLocationSnapshot,
    },
    payment: buildPaymentView(order.payment, order.total, proofs),
    ...(order.notes ? { notes: order.notes } : {}),
    ...(order.tracking ? { tracking: { carrierName: order.tracking.carrierName, trackingNumber: order.tracking.trackingNumber, url: order.tracking.url } } : {}),
    ...(order.invoiceNumber ? { invoiceNumber: order.invoiceNumber } : {}),
    timeline: buildTimelineView(order.timeline),
    canCancel,
  };
}


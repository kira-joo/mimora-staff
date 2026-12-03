import { createHash } from "node:crypto";
import mongoose from "mongoose";
import { ConflictError } from "@kira-joo/backend-toolkit-core";
import { resolveSession, withTransaction } from "@kira-joo/backend-toolkit-mongoose";
import { SortOrder, ZERO, sum } from "@kira-joo/toolkit-common";
import { maintainProductListingRollup } from "../../../catalog/rollups/maintain-product-listing";
import { toEvaluablePromotion } from "../../../commerce/promotion-evaluable";
import { OrderLineModel, type OrderLineSchema, type OrderSchema } from "../../../commerce/order.schema";
import { appendOrderTimelineEntry } from "../../../commerce/order-timeline";
import { getStoreDefaultLocale } from "../../../content/default-locale";
import { activityLogRepository, orderLineRepository, orderRepository, promotionRepository, stockMovementRepository } from "../../../core/repositories";
import { backOffBeforeRetry, CONTENDED_MAX_RETRIES } from "../../../core/transactions/contention-backoff";
import type { WithTimestamps } from "../../../core/with-timestamps";
import { recordSaleMovements, releaseStock, reserveStock } from "../../../engines/order-placement/reserve-stock";
import { calculatePricing } from "../../../engines/pricing/calculate-pricing";
import { evaluatePromotion } from "../../../engines/promotions/evaluate-promotion";
import { meetsOrderMinimum } from "../../../engines/shipping/resolve-shipping";
import type { OrderEditDraftDto, SaveOrderEditDto } from "../../dto/edit-order.dto";
import { currentDeliveryZone, loadEditFulfilment, priceEditFulfilment } from "./delivery";
import { priceEditLines, type RevisedLine } from "./line-pricing";
import { orderEditLock, orderEditLockMessage } from "./policy";

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

async function loadEditable(id: string) {
  const order = await orderRepository.findOne({ where: { _id: id }, lean: true });
  const locked = orderEditLock(order);
  if (locked) throw new ConflictError(orderEditLockMessage[locked]);
  const lines = await orderLineRepository.findAll({ where: { orderId: order._id }, sort: { field: "lineNumber", order: SortOrder.ASC }, lean: true });
  if (!lines.length) throw new ConflictError("This order has no existing line snapshot to edit.");
  const { updatedAt } = order as WithTimestamps<OrderSchema>;
  const revision = hash([id, updatedAt, order.timeline.length, order.status, order.payment.status, lines.map((line) => [line._id, line.quantity, line.unitPrice.toFixed(2)])]);
  return { order, lines, revision, updatedAt };
}

const lineView = (line: RevisedLine | OrderLineSchema) => ({
  variantId: String(line.variantId), sku: line.sku, productName: line.productName, variantDescription: line.variantDescription,
  quantity: line.quantity, unitPrice: line.unitPrice.toFixed(2), lineTotal: line.lineTotal.toFixed(2),
});

export async function getEditableOrder(id: string) {
  return withTransaction(async (tx) => {
    const { order, lines, revision } = await loadEditable(id);
    const { settings, zones } = await loadEditFulfilment(order.fulfilment.mode);
    return tx.complete({
      revision, locale: order.checkoutLocale ?? await getStoreDefaultLocale(),
      lines: lines.map(lineView), notes: order.notes ?? "", address: order.fulfilment.addressSnapshot,
      zoneId: currentDeliveryZone(order, zones)?._id.toString(),
      byZone: order.fulfilment.mode === "DELIVERY" && settings?.shippingFeeMode === "BY_ZONE",
      zones: zones.map((zone) => ({ id: String(zone._id), name: zone.name })),
      total: order.total.toFixed(2),
    });
  });
}

async function existingDiscount(order: OrderSchema, previous: OrderLineSchema[], priced: Awaited<ReturnType<typeof priceEditLines>>) {
  const original = order.appliedPromotion;
  if (!original) {
    if (order.discount?.gt(0) || previous.some((line) => line.promotionCode || line.lineDiscount?.gt(0))) {
      throw new ConflictError("This order has a legacy discount without a promotion snapshot. Price changes are locked.");
    }
    return undefined;
  }
  const promotion = await promotionRepository.findOne({ where: { _id: original.promotionId }, skipThrowError: true });
  if (!promotion) throw new ConflictError("The order's original promotion is unavailable. Price changes are locked.");
  const rules = toEvaluablePromotion(promotion);
  const total = sum(priced.lines.map((line) => line.lineTotal));
  // Reuse the existing redemption. Basket eligibility still applies; this is neither a new promotion nor a new use.
  const result = evaluatePromotion({
    ...rules, type: original.type, value: original.value, active: true, limits: {},
    conditions: { ...rules.conditions, startsAt: undefined, endsAt: undefined, firstOrderOnly: false },
  }, {
    now: order.placedAt, subtotal: total, customerUses: 0, isFirstOrder: false,
    lines: priced.lines.map((line) => {
      const product = priced.products.get(String(priced.variants.get(String(line.variantId))!.productId))!;
      return { productId: String(product._id), variantId: String(line.variantId), categoryId: String(product.categoryId), collectionIds: product.collectionIds.map(String), lineTotal: line.lineTotal };
    }),
  });
  if (!result.applicable) throw new ConflictError("These changes would make the order ineligible for its original promotion.");
  return result.effect;
}

function totals(order: OrderSchema) {
  return { subtotal: order.subtotal.toFixed(2), discount: (order.discount ?? ZERO).toFixed(2), shippingFee: order.fulfilment.fee.toFixed(2),
    giftWrapFee: (order.giftWrap?.fee ?? ZERO).toFixed(2), tax: (order.tax ?? ZERO).toFixed(2), total: order.total.toFixed(2) };
}

async function prepare(id: string, draft: OrderEditDraftDto, now: Date) {
  const { order, lines: previous, revision, updatedAt } = await loadEditable(id);
  if (draft.revision !== revision) throw new ConflictError("This order changed. Reopen the editor to review the latest order.");
  const locale = order.checkoutLocale ?? await getStoreDefaultLocale();
  const notes = draft.notes ?? order.notes ?? "";
  const itemsChanged = draft.lines !== undefined;
  const monetary = itemsChanged || draft.address !== undefined;
  let nextOrder = order;
  let priced: Awaited<ReturnType<typeof priceEditLines>> | undefined;
  if (monetary) {
    const tax = order.invoiceSnapshot?.tax;
    if (!tax) throw new ConflictError("The original tax settings are missing. Price changes are locked.");
    priced = await priceEditLines(previous, draft.lines, locale, itemsChanged);
    const { fulfilment, shipping } = await priceEditFulfilment(order, draft.address, now, locale);
    const price = calculatePricing({
      lines: priced.lines.map((line) => ({ unitBasePrice: line.unitPrice, quantity: line.quantity })),
      discount: await existingDiscount(order, previous, priced),
      shippingFee: shipping.fee,
      giftWrapFee: order.giftWrap?.fee,
      tax,
    });
    if (!meetsOrderMinimum(price.subtotal, shipping.orderMinimum)) throw new ConflictError("The edited order is below the fulfilment minimum.");
    nextOrder = { ...order, fulfilment: { ...fulfilment, fee: price.shippingFee }, subtotal: price.subtotal, discount: price.discount, tax: price.tax, total: price.total };
  }
  const before = { ...totals(order), lines: previous.map(lineView), address: order.fulfilment.addressSnapshot, notes: order.notes ?? "" };
  const after = { ...totals(nextOrder), lines: (priced?.lines ?? previous).map(lineView), address: nextOrder.fulfilment.addressSnapshot, notes };
  const summary = { before, ...after, totalChange: nextOrder.total.minus(order.total).toFixed(2) };
  if (hash(before) === hash(after) && String(order.fulfilment.zoneId) === String(nextOrder.fulfilment.zoneId)) throw new ConflictError("There are no changes to save.");
  return { order, previous, priced, nextOrder, notes, revision, updatedAt,
    quote: { ...summary, digest: hash([revision, summary, nextOrder.fulfilment.zoneId, nextOrder.fulfilment.promisedWindow, nextOrder.fulfilment.dispatchBy]) } };
}

/** Preview only reads. No checkout, payment, inventory, promotion, or audit writes occur here. */
export async function previewOrderEdit(id: string, draft: OrderEditDraftDto, now: Date) {
  return withTransaction(async (tx) => tx.complete((await prepare(id, draft, now)).quote));
}

async function verifyReservation(order: OrderSchema, previous: OrderLineSchema[], priced: Awaited<ReturnType<typeof priceEditLines>>) {
  const changes = [...priced.additions, ...priced.releases];
  if (!changes.length) return;
  const movements = await stockMovementRepository.findAll({
    where: { orderId: order._id, variantId: { $in: changes.map((entry) => entry.variantId) } },
    select: { variantId: true, delta: true }, lean: true,
  });
  const balances = new Map<string, number>();
  for (const entry of movements) balances.set(String(entry.variantId), (balances.get(String(entry.variantId)) ?? 0) - entry.delta);
  for (const { variantId } of changes) {
    const quantity = previous.find((line) => String(line.variantId) === String(variantId))?.quantity ?? 0;
    if ((balances.get(String(variantId)) ?? 0) !== quantity) throw new ConflictError("The original stock deductions cannot be verified for this order.");
  }
}

async function writeLines(order: OrderSchema, previous: OrderLineSchema[], lines: RevisedLine[]) {
  const session = resolveSession();
  const retained = new Set(lines.flatMap((line) => line._id ? [String(line._id)] : []));
  const removed = previous.filter((line) => !retained.has(String(line._id))).map((line) => line._id);
  if (removed.length) await OrderLineModel.deleteMany({ orderId: order._id, _id: { $in: removed } }, { session });
  for (const line of lines) {
    const { _id, ...fields } = line;
    if (_id) {
      await orderLineRepository.updateAtomic({ _id, orderId: order._id }, { $set: { quantity: fields.quantity, unitPrice: fields.unitPrice, lineTotal: fields.lineTotal } });
    } else {
      await orderLineRepository.save({ ...fields, promotionCode: order.appliedPromotion?.code });
    }
  }
}

function auditPricing(quote: Awaited<ReturnType<typeof prepare>>["quote"]["before"]) {
  const { subtotal, discount, shippingFee, giftWrapFee, tax, total, lines } = quote;
  return { subtotal, discount, shippingFee, giftWrapFee, tax, total,
    lines: lines.map(({ variantId, sku, quantity, unitPrice, lineTotal }) => ({ variantId, sku, quantity, unitPrice, lineTotal })),
  };
}

export type OrderEditQuote = Awaited<ReturnType<typeof previewOrderEdit>>;
export type EditableOrder = Awaited<ReturnType<typeof getEditableOrder>>;

export async function saveOrderEdit(id: string, draft: SaveOrderEditDto, staffId: string, now: Date) {
  return withTransaction(async (tx) => {
    await backOffBeforeRetry(tx.attempt);
    const { order, previous, priced, nextOrder, notes, updatedAt, quote } = await prepare(id, draft, now);
    if (draft.quoteDigest !== quote.digest) throw new ConflictError("The current quote has changed. Preview the order again before saving.");

    // Claim the version before touching any stock. Concurrent transitions and competing edits write this same order.
    await orderRepository.updateAtomic({ _id: order._id, updatedAt: updatedAt ?? { $exists: false }, status: order.status, "payment.status": "NOT_REQUIRED" }, {
      $set: { notes, subtotal: nextOrder.subtotal, discount: nextOrder.discount, tax: nextOrder.tax, total: nextOrder.total, fulfilment: nextOrder.fulfilment },
    });

    const actorId = new mongoose.Types.ObjectId(staffId);
    if (priced) {
      await verifyReservation(order, previous, priced);
      await reserveStock(priced.additions);
      await recordSaleMovements(priced.additions, { orderId: order._id, actorId, at: now, note: "Order edited: quantity added" });
      await releaseStock(priced.releases, { orderId: order._id, actorId, at: now, note: "Order edited: quantity removed" });
      const affectedProducts = new Set([...priced.additions, ...priced.releases].map(({ variantId }) => String(priced.variants.get(String(variantId))!.productId)));
      for (const productId of [...affectedProducts].sort()) await maintainProductListingRollup(new mongoose.Types.ObjectId(productId));
      await writeLines(order, previous, priced.lines);
    }

    const { before, totalChange } = quote;
    const after = quote;
    await activityLogRepository.save({
      actorId, action: "edit", entityType: "Order", entityId: order._id,
      changes: {
        before: auditPricing(before), after: auditPricing(after), totalChange,
        notesChanged: before.notes !== after.notes,
        addressFieldsChanged: [...new Set([...Object.keys(before.address ?? {}), ...Object.keys(after.address ?? {})])]
          .filter((field) => before.address?.[field as keyof NonNullable<typeof before.address>] !== after.address?.[field as keyof NonNullable<typeof after.address>]),
        deliveryZone: { before: order.fulfilment.zoneId, after: nextOrder.fulfilment.zoneId },
      },
    });
    await appendOrderTimelineEntry(order._id, { type: "ORDER_EDITED", at: now, actorType: "STAFF", actorId, metadata: { previousTotal: before.total, total: quote.total } });
    return tx.complete({ orderId: id, total: quote.total });
  }, { maxRetries: CONTENDED_MAX_RETRIES });
}

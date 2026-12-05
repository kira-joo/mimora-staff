import { createHash } from "node:crypto";
import mongoose from "mongoose";
import { ConflictError } from "@kira-joo/backend-toolkit-core";
import { resolveSession, withTransaction } from "@kira-joo/backend-toolkit-mongoose";
import { SortOrder, ZERO, sum, type Money } from "@kira-joo/toolkit-common";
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
import { depositSummary, isPolicyOrder, policyPaymentStatus, requiredDeposit } from "../../../engines/payment-policy/payment-policy";
import { meetsOrderMinimum } from "../../../engines/shipping/resolve-shipping";
import type { OrderEditDraftDto, SaveOrderEditDto } from "../../dto/edit-order.dto";
import { currentDeliveryZone, loadEditFulfilment, priceEditFulfilment } from "./delivery";
import { priceEditLines, type RevisedLine } from "./line-pricing";

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/**
 * Every order can be edited, in every status, whatever its payment method or payment state — the edit changes the
 * order record and its totals, never money that moved. What it may TOUCH depends on how far the order has got:
 *
 * - Only an order that still holds its stock and whose goods have not left (these statuses) moves stock: additions are
 *   reserved, removals released, the sale movements and listing rollups follow. For SHIPPED, IN_TRANSIT, DELIVERED,
 *   COLLECTED and CANCELLED the lines and totals change on the order alone — the goods are with the customer (or the
 *   stock was already returned when it was cancelled), so there is nothing to reserve or release.
 * - Those same statuses never re-date the order: `dispatchBy` and `promisedWindow` are history once it has left.
 */
const STOCK_EDIT_STATUSES: readonly OrderSchema["status"][] = ["PLACED", "CONFIRMED", "PROCESSING", "READY_FOR_PICKUP"];

const holdsStock = (status: OrderSchema["status"]): boolean => STOCK_EDIT_STATUSES.includes(status);

/** Money amount as the wire carries it, or `undefined` when the order does not carry one. */
const amount = (value: Money | null | undefined): Money => value ?? ZERO;

/**
 * The deposit picture of an order placed under the deposit policy — before and after an edit, so the console can say
 * what is now due. `undefined` for a legacy order, which has none. `amountReceived` is never touched by an edit.
 */
function depositBlock(order: Pick<OrderSchema, "total" | "payment">, status: OrderSchema["payment"]["status"], depositRequired: Money) {
  const amountReceived = amount(order.payment.amountReceived);
  const summary = depositSummary({ total: order.total, depositRequired, amountReceived });
  return {
    paymentStatus: status,
    depositRequired: depositRequired.toFixed(2),
    amountReceived: amountReceived.toFixed(2),
    depositOutstanding: summary.depositOutstanding.toFixed(2),
    remainingBalance: summary.remainingBalance.toFixed(2),
    overpaid: summary.overpaid.toFixed(2),
  };
}

/** What the edit leaves the payment fields as: a recomputed deposit, and a status that follows the verified money when it can. */
function editedPayment(order: OrderSchema, nextTotal: Money) {
  const depositRequired = requiredDeposit(nextTotal);
  const settled = order.payment.status === "PARTIALLY_PAID" || order.payment.status === "VERIFIED";
  const status = settled
    ? policyPaymentStatus({ hasPendingProof: false, amountReceived: amount(order.payment.amountReceived), total: nextTotal, lastProofRejected: false })
    : order.payment.status;
  return { depositRequired, status };
}

async function loadEditable(id: string) {
  const order = await orderRepository.findOne({ where: { _id: id }, lean: true });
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
      /** The order's fulfilment status, and whether saving a quantity change will move stock (false once the goods have left or the order is cancelled). */
      orderStatus: order.status,
      stockAdjusts: holdsStock(order.status),
      /** Deposit-policy orders only: what is due now, so the editor can show the effect of a change. */
      ...(isPolicyOrder(order) ? { deposit: depositBlock(order, order.payment.status, amount(order.payment.depositRequired)) } : {}),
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
      const variant = priced.variants.get(String(line.variantId));
      const product = variant && priced.products.get(String(variant.productId));
      if (!product) throw new ConflictError("An order item no longer exists in the catalog, so its promotion cannot be re-checked. Price changes are locked.");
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
    priced = await priceEditLines(previous, draft.lines, locale, itemsChanged, holdsStock(order.status));
    const { fulfilment, shipping } = await priceEditFulfilment(order, draft.address, now, locale, { freezeDates: !holdsStock(order.status) });
    const price = calculatePricing({
      lines: priced.lines.map((line) => ({ unitBasePrice: line.unitPrice, quantity: line.quantity })),
      discount: await existingDiscount(order, previous, priced),
      shippingFee: shipping.fee,
      giftWrapFee: order.giftWrap?.fee,
      tax,
    });
    if (!meetsOrderMinimum(price.subtotal, shipping.orderMinimum)) throw new ConflictError("The edited order is below the fulfilment minimum.");
    // Money already returned to the customer cannot be un-returned: the order may not be edited to cost less than that.
    if (price.total.lessThan(amount(order.refundedTotal))) {
      throw new ConflictError(`The total cannot be reduced below the amount already refunded (EGP ${amount(order.refundedTotal).toFixed(2)}).`);
    }
    nextOrder = { ...order, fulfilment: { ...fulfilment, fee: price.shippingFee }, subtotal: price.subtotal, discount: price.discount, tax: price.tax, total: price.total };
  }
  const before = { ...totals(order), lines: previous.map(lineView), address: order.fulfilment.addressSnapshot, notes: order.notes ?? "" };
  const after = { ...totals(nextOrder), lines: (priced?.lines ?? previous).map(lineView), address: nextOrder.fulfilment.addressSnapshot, notes };
  // A deposit-policy order recomputes its deposit from the new total (a total that did not change keeps its snapshot);
  // a legacy order has no deposit and never carries this block. `amountReceived` is never touched.
  const edited = isPolicyOrder(order) ? (monetary ? editedPayment(order, nextOrder.total) : { depositRequired: amount(order.payment.depositRequired), status: order.payment.status }) : undefined;
  const deposit = edited
    ? { before: depositBlock(order, order.payment.status, amount(order.payment.depositRequired)), after: depositBlock(nextOrder, edited.status, edited.depositRequired) }
    : undefined;
  const summary = { before, ...after, totalChange: nextOrder.total.minus(order.total).toFixed(2), ...(deposit ? { deposit } : {}) };
  if (hash(before) === hash(after) && String(order.fulfilment.zoneId) === String(nextOrder.fulfilment.zoneId)) throw new ConflictError("There are no changes to save.");
  return { order, previous, priced, nextOrder, notes, revision, updatedAt, edited,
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
    const { order, previous, priced, nextOrder, notes, updatedAt, quote, edited } = await prepare(id, draft, now);
    if (draft.quoteDigest !== quote.digest) throw new ConflictError("The current quote has changed. Preview the order again before saving.");

    /*
     * Claim the version before touching any stock. Concurrent transitions, verifications, refunds and competing edits
     * all write this same order, so the filter pins everything the edit decided on: the fulfilment status, the payment
     * status (and, for a deposit-policy order, the verified amount), and the version. `amountReceived` and the proofs
     * are never written here — only the deposit snapshot and, when the verified money now says so, the payment status.
     */
    await orderRepository.updateAtomic({
      _id: order._id, updatedAt: updatedAt ?? { $exists: false }, status: order.status, "payment.status": order.payment.status,
      ...(edited ? { "payment.amountReceived": Number(amount(order.payment.amountReceived).toFixed(2)) } : {}),
    }, {
      $set: {
        notes, subtotal: nextOrder.subtotal, discount: nextOrder.discount, tax: nextOrder.tax, total: nextOrder.total, fulfilment: nextOrder.fulfilment,
        ...(edited ? { "payment.depositRequired": edited.depositRequired, "payment.status": edited.status } : {}),
      },
    });

    const actorId = new mongoose.Types.ObjectId(staffId);
    const stockMoves = holdsStock(order.status);
    if (priced && stockMoves) {
      await verifyReservation(order, previous, priced);
      await reserveStock(priced.additions);
      await recordSaleMovements(priced.additions, { orderId: order._id, actorId, at: now, note: "Order edited: quantity added" });
      await releaseStock(priced.releases, { orderId: order._id, actorId, at: now, note: "Order edited: quantity removed" });
      const affectedProducts = new Set([...priced.additions, ...priced.releases].map(({ variantId }) => String(priced.variants.get(String(variantId))!.productId)));
      for (const productId of [...affectedProducts].sort()) await maintainProductListingRollup(new mongoose.Types.ObjectId(productId));
    }
    // The lines are rewritten whatever the status; only stock above depends on it.
    if (priced) await writeLines(order, previous, priced.lines);

    /*
     * Stock is recorded honestly in the audit trail and on the timeline: moved, or deliberately not moved because the
     * order's goods have left (or it was cancelled and its stock already released).
     */
    const stockAdjusted = Boolean(priced && stockMoves && (priced.additions.length > 0 || priced.releases.length > 0));
    const stockNote = stockMoves ? undefined : `Stock was not adjusted: the order is ${order.status}.`;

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
        stockAdjusted, ...(stockNote ? { stockNote } : {}), orderStatus: order.status,
        ...(quote.deposit ? { deposit: quote.deposit } : {}),
      },
    });
    await appendOrderTimelineEntry(order._id, {
      type: "ORDER_EDITED", at: now, actorType: "STAFF", actorId,
      metadata: { previousTotal: before.total, total: quote.total, stockAdjusted, ...(stockNote ? { stockNote } : {}), ...(quote.deposit ? { depositRequiredBefore: quote.deposit.before.depositRequired, depositRequiredAfter: quote.deposit.after.depositRequired } : {}) },
    });
    return tx.complete({ orderId: id, total: quote.total, stockAdjusted, ...(quote.deposit ? { deposit: quote.deposit } : {}) });
  }, { maxRetries: CONTENDED_MAX_RETRIES });
}

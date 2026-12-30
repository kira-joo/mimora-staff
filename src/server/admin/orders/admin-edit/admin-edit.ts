import mongoose from "mongoose";
import { ConflictError } from "@kira-joo/backend-toolkit-core";
import { resolveSession, withTransaction } from "@kira-joo/backend-toolkit-mongoose";
import { SortOrder, ZERO, resolveLocalized, sum } from "@kira-joo/toolkit-common";
import { maintainProductListingRollup } from "../../../catalog/rollups/maintain-product-listing";
import { OrderLineModel, type OrderLineSchema, type OrderSchema } from "../../../commerce/order.schema";
import { appendOrderTimelineEntry } from "../../../commerce/order-timeline";
import { getStoreDefaultLocale } from "../../../content/default-locale";
import { activityLogRepository, orderLineRepository, orderRepository, pickupLocationRepository, productRepository, promotionRepository, variantRepository } from "../../../core/repositories";
import { backOffBeforeRetry, CONTENDED_MAX_RETRIES } from "../../../core/transactions/contention-backoff";
import { recordSaleMovements, releaseStock, reserveStock } from "../../../engines/order-placement/reserve-stock";
import { resolveGiftWrap } from "../../../engines/gift-wrap/resolve-gift-wrap";
import { isPolicyOrder, paymentSummary } from "../../../engines/payment-policy/payment-policy";
import { calculatePricing } from "../../../engines/pricing/calculate-pricing";
import { meetsOrderMinimum } from "../../../engines/shipping/resolve-shipping";
import type { AdminEditSaveDto, AdminEditPreviewDto } from "../../dto/admin-edit-order.dto";
import { destroyImagesOnCommit } from "../../media/image-cleanup";
import { resolveLineProducts } from "../resolve-line-products";
import { loadEditFulfilment } from "../edit-order/delivery";
import { editedPaymentStatus, hash, holdsStock, verifyReservation } from "../edit-order/edit-order-shared";
import { planDiscount, type DiscountPlan } from "./admin-edit-discount";
import { currentEngineFee, modeChangeAllowed, planFulfilment } from "./admin-edit-fulfilment";
import { planGiftWrap } from "./admin-edit-gift-wrap";
import { catalogVariantIds, planLines, reconcileStock, type EditCatalog, type PlannedLine, type StockPlan } from "./admin-edit-lines";
import { draftOf, paymentPicture, revisionOf, snapshotOf, stateOfOrder, type EditState } from "./admin-edit-snapshot";
import type { AdminEditQuote, AdminEditResult, AdminEditableOrder, AdminOrderDraft } from "./admin-edit.types";

/**
 * The Admin Order Editor. Staff may change an order's items, prices, contact, address, delivery, gift wrap, discount
 * and notes in EVERY status — it corrects the record and its totals; it never charges or refunds, never changes the
 * status, the order or invoice number, the invoice's tax snapshot, tracking, payment proofs or the guest access link.
 *
 * It is built from the original editor's parts (`../edit-order`): the same revision + quote-digest concurrency, the same
 * atomic version claim, the same stock reservation, ledger check and listing rollups, the same shipping engine and the
 * same pricing engine. What differs is the breadth of the draft, not the machinery.
 *
 * Preview reads; save is the only writer, and it is one transaction: the version claim, promotion counters, stock,
 * lines, audit trail and timeline commit together or not at all.
 */

const key = (id: unknown) => String(id).toLowerCase();

async function loadEditable(id: string) {
  const order = await orderRepository.findOne({ where: { _id: id }, lean: true });
  const lines = await orderLineRepository.findAll({ where: { orderId: order._id }, sort: { field: "lineNumber", order: SortOrder.ASC }, lean: true });
  if (!lines.length) throw new ConflictError("This order has no existing line snapshot to edit.");
  const { updatedAt } = order as OrderSchema & { updatedAt?: Date };
  return { order, lines, updatedAt, revision: revisionOf(order, lines) };
}

async function loadCatalog(variantIds: string[]): Promise<EditCatalog> {
  const ids = [...new Set(variantIds.map(key))];
  const variants = await variantRepository.findByIds(ids);
  const products = await productRepository.findByIds([...new Set(variants.map((variant) => String(variant.productId)))]);
  return {
    variants: new Map(variants.map((variant) => [key(variant._id), variant] as const)),
    products: new Map(products.map((product) => [key(product._id), product] as const)),
  };
}

const loadPickupLocations = () => pickupLocationRepository.findAll({ where: { active: true }, sort: { field: "order", order: SortOrder.ASC }, lean: true });
type PickupLocations = Awaited<ReturnType<typeof loadPickupLocations>>;

/** Which active pickup location a stored snapshot came from — a best-effort match by name and address (the snapshot keeps no id). */
function matchPickupLocation(snapshot: OrderSchema["fulfilment"]["pickupLocationSnapshot"], locations: PickupLocations) {
  if (!snapshot) return undefined;
  return locations.find((location) => [location.name.en, location.name.ar].includes(snapshot.name) && [location.address.en, location.address.ar].includes(snapshot.address));
}

const modeOf = (order: OrderSchema) => order.fulfilment.mode;

export async function getAdminEditableOrder(id: string): Promise<AdminEditableOrder> {
  return withTransaction(async (tx) => {
    const { order, lines, revision } = await loadEditable(id);
    const locale = order.checkoutLocale ?? await getStoreDefaultLocale();
    const setup = await loadEditFulfilment("DELIVERY");
    const locations = await loadPickupLocations();
    const catalog = await loadCatalog(catalogVariantIds(lines, []));
    const pickupLocationId = matchPickupLocation(order.fulfilment.pickupLocationSnapshot, locations)?._id;
    const state = stateOfOrder(order, lines, { engineFee: currentEngineFee(order, setup), pickupLocationId: pickupLocationId ? String(pickupLocationId) : undefined });
    // Lines placed before their image was snapshotted fall back to the product's image today — the same batched fallback the invoice uses.
    const missing = state.lines.flatMap((line, index) => (line.imageUrl || line.kind === "CUSTOM" ? [] : [{ line, source: lines[index]! }]));
    if (missing.length) {
      const products = await resolveLineProducts(missing.map(({ source }) => ({ lineNumber: source.lineNumber, variantId: source.variantId, productId: source.productId })));
      for (const { line, source } of missing) line.imageUrl = products.get(source.lineNumber)?.imageUrl;
    }
    const settings = setup.settings;
    const draft = draftOf(state, { override: state.shippingFeeOverridden, fee: state.shippingFee });
    // Only a zone the store can still price by is offered back; an order in a since-deactivated zone keeps it without the console naming it.
    if (draft.fulfilment.zoneId && !setup.zones.some((zone) => String(zone._id) === draft.fulfilment.zoneId)) delete draft.fulfilment.zoneId;
    const wrap = resolveGiftWrap({ giftWrapEnabled: settings?.giftWrapEnabled, giftWrapFee: settings?.giftWrapFee }, true);
    const current = order.fulfilment.mode;
    const modes = (["DELIVERY", "PICKUP"] as const).filter((mode) => mode === current || (mode === "DELIVERY" ? settings?.deliveryEnabled : settings?.pickupEnabled) !== false);
    return tx.complete({
      revision, orderId: String(order._id), orderNumber: order.orderNumber, status: order.status, locale,
      paymentMethod: order.payment.method, paymentStatus: order.payment.status, ...(order.payment.policy ? { policy: order.payment.policy } : {}),
      stockAdjusts: holdsStock(order.status), modeChangeAllowed: modeChangeAllowed(order.status),
      draft,
      current: snapshotOf(state, (variantId) => catalog.variants.get(key(variantId))?.price),
      options: {
        modes: [...modes], byZone: settings?.shippingFeeMode === "BY_ZONE",
        zones: setup.zones.map((zone) => ({ id: String(zone._id), name: resolveLocalized(zone.name, locale) })),
        pickupLocations: locations.map((location) => ({ id: String(location._id), name: resolveLocalized(location.name, locale), address: resolveLocalized(location.address, locale) })),
        giftWrap: { available: wrap.available, ...(wrap.fee ? { unitFee: wrap.fee.toFixed(2) } : {}) },
      },
      ...(isPolicyOrder(order) ? { payment: paymentPicture(order, order.payment.status) } : {}),
    });
  });
}

const trimmedOr = (draft: string | undefined, current: string | undefined) => (draft === undefined ? current : draft.trim() || undefined);

async function prepare(id: string, input: AdminEditPreviewDto, now: Date, staffId: string) {
  const { order, lines: previous, revision, updatedAt } = await loadEditable(id);
  if (input.revision !== revision) throw new ConflictError("This order changed. Reopen the editor to review the latest order.");
  const draft = input.draft as AdminOrderDraft;
  const locale = order.checkoutLocale ?? await getStoreDefaultLocale();
  const tax = order.invoiceSnapshot?.tax;
  if (!tax) throw new ConflictError("The original tax settings are missing. Price changes are locked.");
  const actorId = new mongoose.Types.ObjectId(staffId);
  const holds = holdsStock(order.status);

  const catalog = await loadCatalog(catalogVariantIds(previous, draft.lines));
  const planned = planLines({ previous, draft: draft.lines, catalog, locale });
  const subtotal = sum(planned.map((line) => line.lineTotal));
  const stock: StockPlan = holds ? reconcileStock({ previous, planned, catalog }) : { additions: [], releases: [], movements: [], warnings: [] };

  const setup = await loadEditFulfilment("DELIVERY");
  const locations = await loadPickupLocations();
  const fulfilment = await planFulfilment({ order, draft: draft.fulfilment, locale, now, holdsStock: holds });
  const giftWrap = planGiftWrap({ existing: order.giftWrap, draft: draft.giftWrap, settings: { giftWrapEnabled: setup.settings?.giftWrapEnabled, giftWrapFee: setup.settings?.giftWrapFee } });
  const discount: DiscountPlan = await planDiscount({ order, previous, planned, catalog, draft: draft.discount ?? { kind: "KEEP" }, subtotal, now, actorId });

  const warnings = [...stock.warnings, ...discount.warnings];
  let effect = discount.effect;
  if (effect?.waivesShippingFee && draft.fulfilment.shippingFeeOverride != null && fulfilment.fulfilment.mode === "DELIVERY") {
    effect = { ...effect, waivesShippingFee: false };
    warnings.push("The promotion's free shipping was not applied because the delivery fee was set by hand.");
  }
  const pricing = calculatePricing({
    lines: planned.map((line) => ({ unitBasePrice: line.unitPrice, quantity: line.quantity })),
    discount: effect, shippingFee: fulfilment.fee, giftWrapFee: giftWrap?.fee, tax,
  });
  if (!meetsOrderMinimum(pricing.subtotal, fulfilment.orderMinimum)) warnings.push("The edited order is below the fulfilment minimum (allowed at staff discretion).");

  // Payment: never charged or refunded. A policy order re-derives its status from the verified money against the new total.
  const policy = isPolicyOrder(order);
  const editedStatus = policy ? editedPaymentStatus(order, pricing.total) : undefined;
  const nextOrder = { ...order, total: pricing.total };
  const payment = editedStatus ? { before: paymentPicture(order, order.payment.status), after: paymentPicture(nextOrder, editedStatus) } : undefined;
  if (payment && paymentSummary({ total: pricing.total, amountReceived: order.payment.amountReceived ?? ZERO }).overpaid.greaterThan(0)) {
    warnings.push(`The order is now overpaid by ${payment.after.overpaid}: ${payment.after.amountReceived} was received against a total of ${pricing.total.toFixed(2)}. Nothing was refunded automatically.`);
  }
  const refunded = order.refundedTotal ?? ZERO;
  if (pricing.total.lessThan(refunded)) {
    warnings.push(`The new total (${pricing.total.toFixed(2)}) is below the ${refunded.toFixed(2)} already refunded. Nothing was refunded or charged automatically.`);
  }

  const beforePickup = matchPickupLocation(order.fulfilment.pickupLocationSnapshot, locations)?._id;
  const before = stateOfOrder(order, previous, { engineFee: currentEngineFee(order, setup), pickupLocationId: beforePickup ? String(beforePickup) : undefined });
  const after: EditState = {
    lines: planned.map((line) => ({
      ...(line._id ? { lineId: String(line._id) } : {}), kind: line.kind === "CUSTOM" ? "CUSTOM" as const : "CATALOG" as const, customName: line.customName,
      variantId: line.variantId ? String(line.variantId) : undefined, productId: line.productId ? String(line.productId) : undefined, sku: line.sku, productName: line.productName,
      variantDescription: line.variantDescription, imageUrl: line.imageUrl, imagePublicId: line.imagePublicId, quantity: line.quantity, unitPrice: line.unitPrice, priceOverridden: line.priceOverridden,
      lineDiscount: ZERO, lineTotal: line.lineTotal, note: line.note,
    })),
    subtotal: pricing.subtotal, discount: pricing.discount, discountSource: discount.source, tax: pricing.tax, total: pricing.total,
    shippingFee: pricing.shippingFee, shippingFeeOverridden: fulfilment.feeOverridden, giftWrap, taxMode: tax.mode,
    guestName: trimmedOr(draft.contact.name, order.guestName), guestPhone: trimmedOr(draft.contact.phone, order.guestPhone), guestEmail: trimmedOr(draft.contact.email, order.guestEmail),
    notes: trimmedOr(draft.notes, order.notes), giftMessage: trimmedOr(draft.giftMessage, order.giftMessage),
    fulfilment: fulfilment.fulfilment,
    pickupLocationId: draft.fulfilment.pickupLocationId ?? (fulfilment.modeChanged ? undefined : before.pickupLocationId),
  };
  const catalogPrice = (variantId: string) => catalog.variants.get(key(variantId))?.price;
  const beforeSnapshot = snapshotOf(before, catalogPrice);
  const afterSnapshot = snapshotOf(after, catalogPrice);
  const note = holds ? undefined : `Stock was not adjusted: the order is ${order.status}.`;
  const body = {
    before: beforeSnapshot, after: afterSnapshot, totalChange: pricing.total.minus(order.total).toFixed(2), ...(payment ? { payment } : {}),
    stock: { adjusts: holds, ...(note ? { note } : {}), movements: stock.movements }, warnings,
  };
  const dates = [fulfilment.fulfilment.dispatchBy, fulfilment.fulfilment.promisedWindow];
  const quote: AdminEditQuote = { ...body, digest: hash([revision, body, dates, discount.appliedPromotion ? String(discount.appliedPromotion.promotionId) : null]) };
  const changed = hash(beforeSnapshot) !== hash(afterSnapshot) || modeOf(order) !== fulfilment.fulfilment.mode;
  return { order, previous, planned, catalog, stock, fulfilment, giftWrap, discount, pricing, editedStatus, updatedAt, before, after, quote, changed, effect };
}

/** Preview only reads. No order, line, stock, promotion, payment or audit write happens here. */
export async function previewAdminOrderEdit(id: string, input: AdminEditPreviewDto, now: Date, staffId: string): Promise<AdminEditQuote> {
  return withTransaction(async (tx) => tx.complete((await prepare(id, input, now, staffId)).quote));
}

const set = <T extends object>(target: Record<string, unknown>, unset: Record<string, ""> , field: string, value: T | string | undefined) => {
  if (value === undefined || value === "") unset[field] = "";
  else target[field] = value;
};

async function writeLines(order: OrderSchema, previous: OrderLineSchema[], planned: PlannedLine[], discount: DiscountPlan) {
  const retained = new Set(planned.flatMap((line) => (line._id ? [String(line._id)] : [])));
  const removed = previous.filter((line) => !retained.has(String(line._id))).map((line) => line._id);
  if (removed.length) await OrderLineModel.deleteMany({ orderId: order._id, _id: { $in: removed } }, { session: resolveSession() });
  for (const line of planned) {
    const code = discount.lineCode.mode === "set" ? discount.lineCode.code : undefined;
    if (line.kind === "CUSTOM") {
      // A custom line is written whole: it has no snapshot to preserve and no stock, variant or catalog to reconcile.
      const fields = { quantity: line.quantity, unitPrice: line.unitPrice, lineTotal: line.lineTotal, customName: line.customName, productName: line.productName, variantDescription: line.variantDescription, priceOverridden: true };
      const optional = { ...(line.note ? { note: line.note } : {}), ...(line.imageUrl ? { imageUrl: line.imageUrl } : {}), ...(line.imagePublicId ? { imagePublicId: line.imagePublicId } : {}) };
      if (line._id) {
        const $unset: Record<string, ""> = {};
        if (!line.note) $unset.note = "";
        if (!line.imageUrl) $unset.imageUrl = "";
        if (!line.imagePublicId) $unset.imagePublicId = "";
        if (discount.lineCode.mode !== "leave") $unset.promotionCode = "";
        await orderLineRepository.updateAtomic({ _id: line._id, orderId: order._id }, { $set: { ...fields, ...optional }, ...(Object.keys($unset).length ? { $unset } : {}) });
      } else {
        await orderLineRepository.save({ orderId: order._id, lineNumber: line.lineNumber, kind: "CUSTOM", ...fields, ...optional });
      }
      continue;
    }
    if (line._id) {
      const $set: Record<string, unknown> = { quantity: line.quantity, unitPrice: line.unitPrice, lineTotal: line.lineTotal };
      const $unset: Record<string, ""> = {};
      set($set, $unset, "note", line.note);
      if (line.priceOverridden) $set.priceOverridden = true; else $unset.priceOverridden = "";
      if (discount.lineCode.mode !== "leave") set($set, $unset, "promotionCode", code);
      if (line.resnapshotted) {
        Object.assign($set, { variantId: line.variantId, sku: line.sku, productName: line.productName, variantDescription: line.variantDescription });
        set($set, $unset, "productId", line.productId as never);
        set($set, $unset, "imageUrl", line.imageUrl);
        set($set, $unset, "unitCost", line.unitCost as never);
      }
      await orderLineRepository.updateAtomic({ _id: line._id, orderId: order._id }, { $set, ...(Object.keys($unset).length ? { $unset } : {}) });
    } else {
      await orderLineRepository.save({
        orderId: order._id, lineNumber: line.lineNumber, variantId: line.variantId, productId: line.productId, sku: line.sku, productName: line.productName,
        variantDescription: line.variantDescription, quantity: line.quantity, unitPrice: line.unitPrice, lineTotal: line.lineTotal,
        ...(line.unitCost ? { unitCost: line.unitCost } : {}), ...(line.imageUrl ? { imageUrl: line.imageUrl } : {}), ...(line.note ? { note: line.note } : {}),
        ...(line.priceOverridden ? { priceOverridden: true } : {}), ...(code ? { promotionCode: code } : {}),
      });
    }
  }
}

/** A promotion's redemption count follows the orders that hold it: the one now applied is counted, the one dropped is un-counted. Canonical id order. */
async function moveRedemption(from: string | undefined, to: string | undefined) {
  if (from === to) return;
  for (const promotionId of [from, to].filter((entry): entry is string => Boolean(entry)).sort()) {
    if (promotionId === to) await promotionRepository.updateAtomic({ _id: promotionId }, { $inc: { usageCount: 1 } }, { skipThrowError: true });
    else await promotionRepository.updateAtomic({ _id: promotionId, usageCount: { $gt: 0 } }, { $inc: { usageCount: -1 } }, { skipThrowError: true });
  }
}

const changedFields = <T extends object>(before: T | undefined, after: T | undefined) =>
  [...new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])].filter((field) => (before as Record<string, unknown> | undefined)?.[field] !== (after as Record<string, unknown> | undefined)?.[field]);

const auditLines = (lines: AdminEditQuote["before"]["lines"]) =>
  lines.map(({ lineId, kind, customName, imageUrl, variantId, sku, quantity, unitPrice, lineTotal, priceOverridden, note }) =>
    ({ lineId, kind, ...(kind === "CUSTOM" ? { customName, ...(imageUrl ? { imageUrl } : {}) } : { variantId, sku }), quantity, unitPrice, lineTotal, priceOverridden, hasNote: Boolean(note) }));

export async function saveAdminOrderEdit(id: string, input: AdminEditSaveDto, staffId: string, now: Date): Promise<AdminEditResult> {
  return withTransaction(async (tx) => {
    await backOffBeforeRetry(tx.attempt);
    const plan = await prepare(id, input, now, staffId);
    const { order, previous, planned, stock, fulfilment, giftWrap, discount, pricing, editedStatus, quote, after } = plan;
    if (input.quoteDigest !== quote.digest) throw new ConflictError("The current quote has changed. Preview the order again before saving.");
    if (!plan.changed) throw new ConflictError("There are no changes to save.");
    const actorId = new mongoose.Types.ObjectId(staffId);

    const $set: Record<string, unknown> = {
      subtotal: pricing.subtotal, discount: pricing.discount, tax: pricing.tax, total: pricing.total,
      fulfilment: { ...fulfilment.fulfilment, fee: pricing.shippingFee },
    };
    const $unset: Record<string, ""> = {};
    set($set, $unset, "guestName", after.guestName);
    set($set, $unset, "guestPhone", after.guestPhone);
    set($set, $unset, "guestEmail", after.guestEmail);
    set($set, $unset, "notes", after.notes);
    set($set, $unset, "giftMessage", after.giftMessage);
    if (giftWrap) $set.giftWrap = giftWrap; else $unset.giftWrap = "";
    if (discount.appliedPromotion) $set.appliedPromotion = discount.appliedPromotion; else if (!discount.legacyAmount) $unset.appliedPromotion = "";
    if (discount.manualDiscount) $set.manualDiscount = discount.manualDiscount; else $unset.manualDiscount = "";
    if (editedStatus && editedStatus !== order.payment.status) $set["payment.status"] = editedStatus;

    /*
     * Claim the version before touching any stock. Concurrent transitions, verifications, refunds and competing edits all
     * write this same order, so the filter pins everything the edit decided on: the version, the fulfilment status, the
     * payment status and (for a policy order) the verified amount. `amountReceived` and the proofs are never written —
     * only, when the verified money now says so, the payment status.
     */
    const claimed = await orderRepository.updateAtomic({
      _id: order._id, updatedAt: plan.updatedAt ?? { $exists: false }, status: order.status, "payment.status": order.payment.status,
      ...(editedStatus ? { "payment.amountReceived": Number((order.payment.amountReceived ?? ZERO).toFixed(2)) } : {}),
    }, { $set, ...(Object.keys($unset).length ? { $unset } : {}) }, { skipThrowError: true });
    if (!claimed) throw new ConflictError("This order changed. Reopen the editor to review the latest order.");

    await moveRedemption(order.appliedPromotion ? String(order.appliedPromotion.promotionId) : undefined, discount.appliedPromotion ? String(discount.appliedPromotion.promotionId) : undefined);

    const stockMoves = holdsStock(order.status);
    if (stockMoves) {
      await verifyReservation(order, previous, [...stock.additions, ...stock.releases]);
      await reserveStock(stock.additions);
      await recordSaleMovements(stock.additions, { orderId: order._id, actorId, at: now, note: "Order edited: quantity added" });
      await releaseStock(stock.releases, { orderId: order._id, actorId, at: now, note: "Order edited: quantity removed" });
      const productIds = new Set([...stock.additions, ...stock.releases].map(({ variantId }) => String(plan.catalog.variants.get(key(variantId))!.productId)));
      for (const productId of [...productIds].sort()) await maintainProductListingRollup(new mongoose.Types.ObjectId(productId));
    }
    await writeLines(order, previous, planned, discount);
    // An uploaded picture a custom line no longer shows (replaced, removed, or gone with its line) is deleted once the edit has committed.
    const shown = new Set(planned.flatMap((line) => line.imagePublicId ?? []));
    destroyImagesOnCommit(tx, previous.flatMap((line) => (line.imagePublicId && !shown.has(line.imagePublicId) ? [line.imagePublicId] : [])));

    const stockAdjusted = stockMoves && (stock.additions.length > 0 || stock.releases.length > 0);
    const stockNote = stockMoves ? undefined : `Stock was not adjusted: the order is ${order.status}.`;
    const { before } = quote;
    const reason = input.reason?.trim() || undefined;
    await activityLogRepository.save({
      actorId, action: "edit", entityType: "Order", entityId: order._id,
      changes: {
        source: "ADMIN_EDITOR",
        before: { subtotal: before.subtotal, discount: before.discount, shippingFee: before.shippingFee, giftWrap: before.giftWrap, tax: before.tax, total: before.total, lines: auditLines(before.lines) },
        after: { subtotal: quote.after.subtotal, discount: quote.after.discount, shippingFee: quote.after.shippingFee, giftWrap: quote.after.giftWrap, tax: quote.after.tax, total: quote.after.total, lines: auditLines(quote.after.lines) },
        totalChange: quote.totalChange,
        // Contact and address are personal data: the audit says WHICH fields changed, never their values.
        contactFieldsChanged: changedFields(before.contact, quote.after.contact),
        addressFieldsChanged: changedFields(before.fulfilment.address, quote.after.fulfilment.address),
        fulfilment: {
          before: { mode: before.fulfilment.mode, zoneId: before.fulfilment.zoneId, ...(before.fulfilment.zoneCustom ? { customZone: before.fulfilment.zone } : {}), pickupLocation: before.fulfilment.pickupLocation?.name, shippingFee: before.shippingFee, shippingFeeOverridden: before.shippingFeeOverridden },
          after: { mode: quote.after.fulfilment.mode, zoneId: quote.after.fulfilment.zoneId, ...(quote.after.fulfilment.zoneCustom ? { customZone: quote.after.fulfilment.zone } : {}), pickupLocation: quote.after.fulfilment.pickupLocation?.name, shippingFee: quote.after.shippingFee, shippingFeeOverridden: quote.after.shippingFeeOverridden },
        },
        deliveryInstructionsChanged: before.fulfilment.deliveryInstructions !== quote.after.fulfilment.deliveryInstructions,
        giftWrap: { before: before.giftWrap, after: quote.after.giftWrap },
        discountSource: { before: before.discountSource, after: quote.after.discountSource },
        giftMessageChanged: (before.giftMessage ?? "") !== (quote.after.giftMessage ?? ""),
        notesChanged: before.notes !== quote.after.notes,
        stockAdjusted, ...(stockNote ? { stockNote } : {}), stockMovements: stock.movements, orderStatus: order.status,
        ...(quote.payment ? { payment: quote.payment } : {}), ...(reason ? { reason } : {}), warnings: quote.warnings,
      },
    });
    await appendOrderTimelineEntry(order._id, {
      type: "ORDER_EDITED", at: now, actorType: "STAFF", actorId, ...(reason ? { reason } : {}),
      metadata: { source: "ADMIN_EDITOR", previousTotal: before.total, total: quote.after.total, stockAdjusted, ...(stockNote ? { stockNote } : {}), ...(reason ? { reason } : {}) },
    });
    return tx.complete({ orderId: id, orderNumber: order.orderNumber, total: quote.after.total, stockAdjusted, ...(quote.payment ? { payment: quote.payment.after } : {}) });
  }, { maxRetries: CONTENDED_MAX_RETRIES });
}

import { ConflictError } from "@kira-joo/backend-toolkit-core";
import { ZERO, toMoney, type Money } from "@kira-joo/toolkit-common";
import type mongoose from "mongoose";
import type { OrderLineSchema, OrderSchema } from "../../../commerce/order.schema";
import { toEvaluablePromotion } from "../../../commerce/promotion-evaluable";
import { promotionRepository } from "../../../core/repositories";
import { evaluatePromotion } from "../../../engines/promotions/evaluate-promotion";
import type { PromotionContext, PromotionRejection } from "../../../engines/promotions/evaluate-promotion.types";
import type { AppliedDiscount } from "../../../engines/pricing/pricing.types";
import type { EditCatalog, PlannedLine } from "./admin-edit-lines";
import type { DraftDiscount } from "./admin-edit.types";

/** What the order's lines say about the promotion: set to this code, cleared, or left alone (a legacy order the editor cannot re-judge). */
export type LinePromotionCode = { mode: "set"; code: string } | { mode: "unset" } | { mode: "leave" };

export interface DiscountPlan {
  /** What `calculatePricing` is given. Absent = no discount. */
  effect?: AppliedDiscount;
  source: { kind: "NONE" } | { kind: "PROMOTION"; code: string } | { kind: "MANUAL"; reason?: string };
  /** The promotion snapshot the order carries after the edit (frozen exactly as placement freezes it). */
  appliedPromotion?: NonNullable<OrderSchema["appliedPromotion"]>;
  /** The staff discount the order carries after the edit. */
  manualDiscount?: NonNullable<OrderSchema["manualDiscount"]>;
  /** A pre-snapshot legacy discount carried over unchanged: neither field above is written, the amount is simply kept. */
  legacyAmount?: Money;
  lineCode: LinePromotionCode;
  warnings: string[];
}

const REJECTION_TEXT: Record<PromotionRejection, string> = {
  INACTIVE: "is not active",
  NOT_STARTED: "has not started yet",
  EXPIRED: "has expired",
  BELOW_MINIMUM: "needs a higher order subtotal than this order has",
  NOT_FIRST_ORDER: "is for first orders only",
  NO_ELIGIBLE_ITEMS: "has no eligible item in this order",
  USAGE_LIMIT_REACHED: "has reached its usage limit",
  CUSTOMER_LIMIT_REACHED: "has reached its per-customer limit",
};

const NO_DISCOUNT: Omit<DiscountPlan, "warnings"> = { source: { kind: "NONE" }, lineCode: { mode: "unset" } };

const evaluationLines = (planned: PlannedLine[], catalog: EditCatalog): PromotionContext["lines"] =>
  planned.map((line) => {
    // A custom item is in the subtotal but matches no product, category, collection or variant scope — and is never looked up.
    if (line.kind === "CUSTOM" || !line.variantId) return { productId: "", variantId: "", categoryId: "", collectionIds: [], lineTotal: line.lineTotal };
    const variant = catalog.variants.get(String(line.variantId).toLowerCase());
    const product = variant && catalog.products.get(String(variant.productId).toLowerCase());
    return {
      productId: product ? String(product._id) : String(line.productId ?? ""), variantId: String(line.variantId),
      categoryId: product ? String(product.categoryId) : "", collectionIds: product ? product.collectionIds.map(String) : [], lineTotal: line.lineTotal,
    };
  });

const cappedAt = (amount: Money, subtotal: Money) => (amount.greaterThan(subtotal) ? subtotal : amount);

/**
 * The discount the edited order carries.
 *
 * - KEEP keeps what the order has. A promotion is re-judged against the new basket exactly as the original editor does
 *   (its own frozen type and value, its live basket conditions, never its dates or limits — this is not a new use). If
 *   the basket no longer qualifies it is NOT an error: no discount is applied and the quote says so, so staff see the
 *   consequence before saving. A staff (manual) discount stays at its amount, capped at the new subtotal.
 * - NONE removes any discount.
 * - PROMOTION by code applies that promotion at staff discretion: its basket conditions must hold, but its usage limits and
 *   first-order-only rule are bypassed, and each bypass is reported as a warning.
 * - MANUAL takes a fixed amount off the subtotal, never more than the subtotal.
 */
export async function planDiscount(input: {
  order: OrderSchema;
  previous: OrderLineSchema[];
  planned: PlannedLine[];
  catalog: EditCatalog;
  draft: DraftDiscount;
  subtotal: Money;
  now: Date;
  actorId: mongoose.Types.ObjectId;
}): Promise<DiscountPlan> {
  const { order, previous, planned, catalog, draft, subtotal, now, actorId } = input;
  const warnings: string[] = [];

  if (draft.kind === "NONE") return { ...NO_DISCOUNT, warnings };

  if (draft.kind === "MANUAL") {
    const requested = toMoney(draft.amount);
    const amount = cappedAt(requested, subtotal);
    if (amount.lessThan(requested)) warnings.push(`The manual discount was capped at the order subtotal (${amount.toFixed(2)}).`);
    if (!amount.greaterThan(ZERO)) return { ...NO_DISCOUNT, warnings };
    const reason = draft.reason?.trim() || undefined;
    return {
      effect: { subtotalDiscount: amount, waivesShippingFee: false }, source: { kind: "MANUAL", ...(reason ? { reason } : {}) },
      manualDiscount: { amount, ...(reason ? { reason } : {}), by: actorId, at: now }, lineCode: { mode: "unset" }, warnings,
    };
  }

  const lines = evaluationLines(planned, catalog);

  if (draft.kind === "PROMOTION") {
    const code = draft.code.trim().toUpperCase();
    const promotion = await promotionRepository.findOne({ where: { code }, skipThrowError: true });
    if (!promotion) throw new ConflictError(`The promotion code "${code}" does not exist.`);
    const rules = toEvaluablePromotion(promotion);
    const holdsIt = String(order.appliedPromotion?.promotionId) === String(promotion._id);
    if (rules.limits.totalUses != null && rules.usageCount - (holdsIt ? 1 : 0) >= rules.limits.totalUses) {
      warnings.push(`Promotion ${code} has reached its usage limit; it was applied at staff discretion.`);
    }
    if (rules.limits.perCustomerUses != null) warnings.push(`Promotion ${code} has a per-customer limit; it was not checked for this customer.`);
    if (rules.conditions.firstOrderOnly) warnings.push(`Promotion ${code} is for first orders only; that condition was not checked.`);
    const result = evaluatePromotion(
      { ...rules, limits: {}, conditions: { ...rules.conditions, firstOrderOnly: false } },
      { now, subtotal, lines, customerUses: 0, isFirstOrder: false }
    );
    if (!result.applicable) throw new ConflictError(`Promotion ${code} cannot be applied: it ${REJECTION_TEXT[result.rejection]}.`);
    return {
      effect: result.effect, source: { kind: "PROMOTION", code }, lineCode: promotion.code ? { mode: "set", code: promotion.code.toUpperCase() } : { mode: "unset" }, warnings,
      appliedPromotion: { promotionId: promotion._id, ...(promotion.code ? { code: promotion.code } : {}), automatic: !promotion.code, name: promotion.name, type: promotion.type, value: promotion.value },
    };
  }

  // KEEP
  const original = order.appliedPromotion;
  if (original) {
    const promotion = await promotionRepository.findOne({ where: { _id: original.promotionId }, skipThrowError: true });
    if (!promotion) {
      warnings.push("The order's original promotion no longer exists, so no discount is applied.");
      return { ...NO_DISCOUNT, warnings };
    }
    const rules = toEvaluablePromotion(promotion);
    // Reuse the existing redemption: basket eligibility applies; dates, limits and first-order rules do not (this is neither a new promotion nor a new use).
    const result = evaluatePromotion(
      { ...rules, type: original.type, value: original.value, active: true, limits: {}, conditions: { ...rules.conditions, startsAt: undefined, endsAt: undefined, firstOrderOnly: false } },
      { now: order.placedAt, subtotal, lines, customerUses: 0, isFirstOrder: false }
    );
    if (!result.applicable) {
      warnings.push(`The order no longer qualifies for its promotion (${original.code ?? original.name.en}: ${REJECTION_TEXT[result.rejection]}), so no discount is applied.`);
      return { ...NO_DISCOUNT, warnings };
    }
    return {
      effect: result.effect, source: { kind: "PROMOTION", code: original.code ?? original.name.en }, appliedPromotion: original,
      lineCode: original.code ? { mode: "set", code: original.code.toUpperCase() } : { mode: "unset" }, warnings,
    };
  }

  if (order.manualDiscount) {
    const amount = cappedAt(order.manualDiscount.amount, subtotal);
    if (amount.lessThan(order.manualDiscount.amount)) warnings.push(`The manual discount was capped at the new order subtotal (${amount.toFixed(2)}).`);
    if (!amount.greaterThan(ZERO)) return { ...NO_DISCOUNT, warnings };
    return {
      effect: { subtotalDiscount: amount, waivesShippingFee: false }, source: { kind: "MANUAL", ...(order.manualDiscount.reason ? { reason: order.manualDiscount.reason } : {}) },
      manualDiscount: { ...order.manualDiscount, amount }, lineCode: { mode: "unset" }, warnings,
    };
  }

  const legacy = order.discount ?? ZERO;
  if (legacy.greaterThan(ZERO) || previous.some((line) => line.promotionCode || line.lineDiscount?.gt(0))) {
    // Placed before promotions were frozen onto the order: there is nothing to re-judge, so the amount is kept as it was.
    const amount = cappedAt(legacy, subtotal);
    warnings.push(`This order carries a discount from before promotions were recorded on orders; its amount (${amount.toFixed(2)}) is kept as it was.`);
    return { effect: { subtotalDiscount: amount, waivesShippingFee: false }, source: { kind: "MANUAL" }, legacyAmount: amount, lineCode: { mode: "leave" }, warnings };
  }
  return { ...NO_DISCOUNT, warnings };
}

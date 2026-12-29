import { readOrderLines } from "../../commerce/read-order-lines";
import { ZERO, type Money } from "@kira-joo/toolkit-common";
import { isPolicyOrder, policyPaymentFields } from "../../engines/payment-policy/payment-policy";
import { SortOrder } from "@kira-joo/toolkit-common";
import { ServiceUnavailableError } from "@kira-joo/backend-toolkit-core";
import { fulfilmentSettingsRepository, paymentProofRepository, staffUserRepository } from "../../core/repositories";
import { privateAssets } from "../../core/assets/asset-providers";
import { PAYMENT_PROOF_SIGNED_URL_TTL_SECONDS } from "../../core/assets/upload-policies";
import { isCustomLine } from "../../commerce/is-custom-line";
import { resolveLineProducts } from "./resolve-line-products";
import type { PaymentProofSchema } from "../../commerce/payment-proof.schema";
import type { WithTimestamps } from "../../core/with-timestamps";

export interface OrderDetailOptions {
  /**
   * Whether the caller holds `Payment.verify` — the permission that guards receipts (a receipt is a customer's bank
   * data, and order-read is held by every fulfilment and support role). The route computes it from the signed-in
   * staff member; the default is `false`, so a caller that forgets to say gets no proof and no link.
   */
  canViewPaymentProofs?: boolean;
}

/** One submission of a payment proof, kept after it is verified or rejected. The link is minted per request and never stored. */
export interface PaymentProofView {
  proofId: string;
  status: "SUBMITTED" | "VERIFIED" | "REJECTED";
  submittedAt: Date;
  /** Payment-policy orders: what the customer said they transferred (a claim only), and what staff verified (the figure that counts). */
  amountClaimed?: Money;
  amountVerified?: Money;
  reviewedAt?: Date;
  reviewedByName?: string;
  rejectionReason?: string;
  /** `STAFF`: a payment staff recorded without a receipt, with how it was paid and their note. It has no file, so none of the four fields below. */
  source?: "STAFF";
  method?: string;
  note?: string;
  filename?: string;
  mimeType?: string;
  /** Short-lived (`PAYMENT_PROOF_SIGNED_URL_TTL_SECONDS`). Absent only when private file storage is not configured. */
  signedUrl?: string;
  signedUrlUnavailable?: true;
}

/**
 * Full immutable snapshot per MDS §6.3 — lines, pricing breakdown,
 * fulfilment snapshot, payment (destination snapshot + verification/refund),
 * the complete timeline, customer/guest snapshot, notes. Nothing here is
 * re-derived from current catalog data — everything is what the order's
 * own documents already snapshot.
 */
/** `depositRequired` is the first policy version's 50% snapshot: stored on old orders, never sent on the wire. */
function withoutLegacyDeposit<T extends { depositRequired?: unknown }>(payment: T): Omit<T, "depositRequired"> {
  const rest: Partial<T> = { ...payment };
  delete rest.depositRequired;
  return rest as Omit<T, "depositRequired">;
}

export async function getOrderDetailAdmin(orderId: string, options: OrderDetailOptions = {}) {
  const { order, lines } = await readOrderLines({ _id: orderId });

  // One batched catalog read, for the product link (only while the product still exists). The image is the line's
  // placement-time snapshot when it has one; the live catalog image is the fallback for lines placed before it existed.
  const lineProducts = await resolveLineProducts(lines);

  // A payment-policy order's proof ROWS (ids, amounts, reviewers — never a receipt link) are part of its payment block for
  // anyone who can read the order; the receipts themselves still need `Payment.verify`.
  const stamped = isPolicyOrder(order);
  const allProofs = options.canViewPaymentProofs || stamped
    ? await paymentProofRepository.findAll({ where: { orderId: order._id }, sort: { field: "submittedAt", order: SortOrder.DESC } })
    : undefined;
  const proofs = options.canViewPaymentProofs ? allProofs : undefined;

  // One lookup resolves every staff actor on the page: timeline entries and proof reviewers.
  const staffIds = new Set<string>();
  for (const entry of order.timeline) if (entry.actorType === "STAFF" && entry.actorId) staffIds.add(entry.actorId.toString());
  for (const proof of allProofs ?? []) if (proof.reviewedBy) staffIds.add(proof.reviewedBy.toString());
  if (order.tracking?.updatedBy) staffIds.add(order.tracking.updatedBy.toString());
  const staff = staffIds.size > 0 ? await staffUserRepository.findAll({ where: { _id: { $in: [...staffIds] } }, select: { name: true } }) : [];
  const staffName = new Map(staff.map((member) => [member._id.toString(), member.name]));

  // Names only: the carrier picker on the ship dialog. The URL templates stay in settings (a different permission).
  const settings = await fulfilmentSettingsRepository.findOne({ where: {}, skipThrowError: true, lean: true });

  return {
    _id: order._id.toString(),
    orderNumber: order.orderNumber,
    placedAt: order.placedAt,
    status: order.status,
    customerId: order.customerId?.toString(),
    guestName: order.guestName,
    guestPhone: order.guestPhone,
    guestEmail: order.guestEmail,
    lines: lines.map((line) => ({
      lineNumber: line.lineNumber,
      // A custom item has no variant or SKU, and no catalog lookup was made for it: its image is the one staff gave it, or none.
      ...(isCustomLine(line)
        ? { kind: "CUSTOM" as const, customName: line.customName, ...(line.imageUrl ? { imageUrl: line.imageUrl } : {}) }
        : {
          variantId: line.variantId?.toString() ?? "",
          /** Read-only enrichment: set only while the product still exists, so the page can link to it. Never part of the snapshot. */
          productId: lineProducts.get(line.lineNumber)?.productId,
          imageUrl: line.imageUrl ?? lineProducts.get(line.lineNumber)?.imageUrl,
          sku: line.sku ?? "",
        }),
      productName: line.productName,
      variantDescription: line.variantDescription,
      quantity: line.quantity,
      unitPrice: line.unitPrice,
      lineTotal: line.lineTotal,
      promotionCode: line.promotionCode,
      lineDiscount: line.lineDiscount,
      /** Staff-written item note (customer-visible) and whether the unit price was set by hand (Admin Order Editor). */
      ...(line.note ? { note: line.note } : {}),
      ...(line.priceOverridden ? { priceOverridden: true } : {}),
    })),
    subtotal: order.subtotal,
    discount: order.discount,
    tax: order.tax,
    ...(order.giftWrap ? { giftWrap: { fee: order.giftWrap.fee, quantity: order.giftWrap.quantity, unitFee: order.giftWrap.unitFee } } : {}),
    total: order.total,
    /** The staff-granted fixed discount, when the order has one instead of a promotion. */
    ...(order.manualDiscount ? { manualDiscount: { amount: order.manualDiscount.amount, ...(order.manualDiscount.reason ? { reason: order.manualDiscount.reason } : {}) } } : {}),
    /** The message that goes with a gift (customer-visible). */
    ...(order.giftMessage ? { giftMessage: order.giftMessage } : {}),
    /** Every refund recorded so far — the payment refund plus refunded returns (`reserveOrderRefund`). */
    refundedTotal: order.refundedTotal ?? ZERO,
    fulfilment: order.fulfilment,
    /**
     * Legacy orders: the stored payment block as it always was. Stamped orders add `policy`, the amount received and
     * what is outstanding (decimal strings, overriding the raw amounts), and `proofs` — every submission, oldest first,
     * with the proof id, the claimed and verified amounts and who reviewed it.
     */
    payment: stamped
      ? {
          ...withoutLegacyDeposit(order.payment),
          ...policyPaymentFields(order.payment, order.total),
          proofs: [...(allProofs ?? [])].reverse().map((proof) => ({
            proofId: proof._id.toString(),
            status: proof.status,
            submittedAt: proof.submittedAt,
            amountClaimed: proof.amountClaimed?.toFixed(2),
            amountVerified: proof.amountVerified?.toFixed(2),
            reviewedAt: proof.reviewedAt,
            reviewedBy: proof.reviewedBy?.toString(),
            rejectionReason: proof.rejectionReason,
            ...recordedByStaff(proof),
          })),
        }
      : order.payment,
    /** Each staff entry carries the acting member's name (an account since removed has none — the id remains). */
    timeline: order.timeline.map((entry) => ({
      type: entry.type,
      at: entry.at,
      actorType: entry.actorType,
      actorId: entry.actorId?.toString(),
      actorName: entry.actorType === "STAFF" && entry.actorId ? staffName.get(entry.actorId.toString()) : undefined,
      reason: entry.reason,
      metadata: entry.metadata,
    })),
    /** Present only for a caller holding `Payment.verify`; every submission, newest first, including verified and rejected ones. */
    paymentProofs: proofs ? await toProofViews(proofs, staffName) : undefined,
    /** The current customer-facing order note. */
    notes: order.notes,
    /** Carrier + tracking number as entered by staff; `url` is the link frozen at entry. Absent until entered. */
    tracking: order.tracking
      ? {
          carrierKey: order.tracking.carrierKey,
          carrierName: order.tracking.carrierName,
          trackingNumber: order.tracking.trackingNumber,
          url: order.tracking.url,
          integration: order.tracking.integration,
          provider: order.tracking.provider,
          logoUrl: order.tracking.logoUrl,
          updatedAt: order.tracking.updatedAt,
          updatedByName: order.tracking.updatedBy ? staffName.get(order.tracking.updatedBy.toString()) : undefined,
        }
      : undefined,
    carriers: (settings?.carriers ?? []).map((carrier) => ({ key: carrier.key, name: carrier.name })),
    /** Absent on orders placed before invoices existed. */
    invoiceNumber: order.invoiceNumber,
    /** D-13 — absent on orders placed before acceptance was recorded. */
    termsVersionAccepted: order.termsVersionAccepted,
    acceptedAt: order.acceptedAt,
    createdAt: (order as WithTimestamps<typeof order>).createdAt,
    updatedAt: (order as WithTimestamps<typeof order>).updatedAt,
  };
}

/** What only a payment recorded by staff carries; nothing for a customer's receipt, whose shape is unchanged. */
function recordedByStaff(proof: Pick<PaymentProofSchema, "source" | "method" | "note">): Pick<PaymentProofView, "source" | "method" | "note"> {
  if (proof.source !== "STAFF") return {};
  return { source: "STAFF", method: proof.method, ...(proof.note ? { note: proof.note } : {}) };
}

async function toProofViews(
  proofs: Awaited<ReturnType<typeof paymentProofRepository.findAll>>,
  staffName: Map<string, string>
): Promise<PaymentProofView[]> {
  let assets: ReturnType<typeof privateAssets> | undefined;
  if (proofs.some((proof) => proof.asset)) {
    try {
      assets = privateAssets();
    } catch (error) {
      // Storage not configured must not take the whole order page down — the proof rows still show, flagged.
      if (!(error instanceof ServiceUnavailableError)) throw error;
    }
  }

  return proofs.map((proof) => ({
    proofId: proof._id.toString(),
    status: proof.status,
    submittedAt: proof.submittedAt,
    ...(proof.amountClaimed ? { amountClaimed: proof.amountClaimed } : {}),
    ...(proof.amountVerified ? { amountVerified: proof.amountVerified } : {}),
    reviewedAt: proof.reviewedAt,
    reviewedByName: proof.reviewedBy ? staffName.get(proof.reviewedBy.toString()) : undefined,
    rejectionReason: proof.rejectionReason,
    ...recordedByStaff(proof),
    ...(proof.asset
      ? {
          filename: proof.asset.filename,
          mimeType: proof.asset.mimeType,
          ...(assets
            ? { signedUrl: assets.signedUrl({ publicId: proof.asset.publicId, format: proof.asset.format }, PAYMENT_PROOF_SIGNED_URL_TTL_SECONDS) }
            : { signedUrlUnavailable: true as const }),
        }
      : {}),
  }));
}

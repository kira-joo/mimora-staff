import { ConflictError, NotFoundError } from "@kira-joo/backend-toolkit-core";
import type { ParsedMultipartFile } from "@kira-joo/backend-toolkit-next";
import { withTransaction } from "@kira-joo/backend-toolkit-mongoose";
import type { Money } from "@kira-joo/toolkit-common";
import mongoose from "mongoose";
import { appendOrderTimelineEntry } from "../../commerce/order-timeline";
import type { OrderSchema } from "../../commerce/order.schema";
import { orderRepository, paymentProofRepository, paymentSettingsRepository } from "../../core/repositories";
import { assertPaymentTransition, canTransitionPayment, timelineEventForPaymentStatus } from "../../engines/order-state/order-state-machine";
import { parsePaymentAmount } from "../../engines/payment-policy/payment-amount";
import { isPolicyOrder } from "../../engines/payment-policy/payment-policy";
import { privateAssets } from "../../core/assets/asset-providers";
import { CLOUDINARY_ROOT } from "../../admin/media/media-targets";
import { orderOwnerFilter, type OrderOwner } from "./order-access";
import type { PaymentProofSubmissionView } from "./order.types";

export type SubmitPaymentProofInput = OrderOwner & {
  orderNumber: string;
  file: ParsedMultipartFile;
  /** The multipart `amount` field: what the customer says they transferred. Required for an order placed under the payment policy; ignored for a legacy order. */
  amount?: string;
  now: Date;
};

/** The payment statuses in which a stamped order accepts another receipt. */
const PROOF_ACCEPTING_STATUSES: readonly OrderSchema["payment"]["status"][] = ["AWAITING_PAYMENT", "REJECTED", "PARTIALLY_PAID"];

/**
 * Why a stamped order cannot take a receipt right now, or `undefined`. One pending receipt at a time: a second
 * submission would give staff two claims about the same transfer to reconcile.
 */
function stampedRefusal(order: Pick<OrderSchema, "status" | "payment">): string | undefined {
  if (order.status === "CANCELLED") return "This order was cancelled, so it cannot accept a payment receipt.";
  const status = order.payment.status;
  if (PROOF_ACCEPTING_STATUSES.includes(status)) return undefined;
  if (status === "SUBMITTED") return "A receipt for this order is already waiting for review.";
  if (status === "VERIFIED") return "This order is already fully paid.";
  if (status === "REFUNDED") return "This order's payment was refunded, so it cannot accept a payment receipt.";
  return `Payment cannot move from ${status} to SUBMITTED.`;
}

/**
 * Submits payment proof for `POST /api/shop/orders/[orderNumber]/payment-proof`.
 *
 * Validates, in order:
 * - Order exists and belongs to this owner (a customer, or a guest holding the order's access token)
 * - **Legacy (unstamped) order:** the order's payment method is configured, enabled, and `requiresProof` in
 *   `PaymentSettings`, and the payment status allows a transition to `SUBMITTED` — exactly as before. `amount` is
 *   ignored.
 * - **Payment-policy order:** `amount` is required (a decimal, > 0, at most 2 places, no more than the order total).
 *   Live `PaymentSettings` are NOT consulted — the method was validated and snapshotted at placement, and disabling
 *   it later must not strand an open order. The status must be AWAITING_PAYMENT, REJECTED or PARTIALLY_PAID: one
 *   pending receipt at a time, and none once the order is fully paid, refunded or cancelled.
 *
 * A receipt is NOT payment. `amountClaimed` is only what the customer says; nothing counts toward the order's received
 * money until staff verify a specific amount (`admin/payments/verify-payment.ts`).
 *
 * **The Cloudinary upload happens before the transaction opens** — this repo's own non-negotiable: no external I/O
 * inside `withTransaction`. If the transaction subsequently aborts, `tx.onAbort` destroys the newly-uploaded asset so
 * a failed submission never leaves an orphaned private file.
 *
 * Transactionally:
 * - Creates a new `PaymentProof` row (submission HISTORY — a rejected proof is a kept row, never overwritten)
 * - Transitions `Order.payment.status` to `SUBMITTED` — for a stamped order through a write guarded on the status it
 *   was read in, so two concurrent submissions cannot both succeed and leave two pending proofs
 * - Appends the `PAYMENT_SUBMITTED` timeline event
 */
export async function submitPaymentProof(input: SubmitPaymentProofInput): Promise<PaymentProofSubmissionView> {
  const { customer, orderNumber, file, now } = input;

  const order = await orderRepository.findOne({ where: orderOwnerFilter(input, orderNumber), skipThrowError: true });
  if (!order) {
    throw new NotFoundError("Order not found.");
  }

  const stamped = isPolicyOrder(order);
  let amountClaimed: Money | undefined;

  if (stamped) {
    // Validated before anything is uploaded: a bad amount costs no storage.
    amountClaimed = parsePaymentAmount(input.amount, order.total, "amount");
    const refusal = stampedRefusal(order);
    if (refusal) throw new ConflictError(refusal);
  } else {
    const paymentSettings = await paymentSettingsRepository.findOne({ where: {}, skipThrowError: true });
    const paymentMethodConfig = paymentSettings?.methods.find(
      (method) => method.method === order.payment.method && method.enabled
    );
    if (!paymentMethodConfig) {
      throw new NotFoundError(`Payment method "${order.payment.method}" is not available.`);
    }
    if (!paymentMethodConfig.requiresProof) {
      throw new ConflictError(`Payment method "${order.payment.method}" does not require a proof.`);
    }

    if (!canTransitionPayment(order.payment.status, "SUBMITTED")) {
      throw new ConflictError(`Payment cannot move from ${order.payment.status} to SUBMITTED.`);
    }
  }

  // External I/O before the transaction — see this function's own doc comment.
  const uploaded = await privateAssets().upload(file.buffer, { folder: `${CLOUDINARY_ROOT}/payment-proofs/orders/${order.orderNumber}` });

  return withTransaction(async (tx) => {
    tx.onAbort(async () => {
      await privateAssets().destroy(uploaded.publicId);
    });

    // A stamped order is read again INSIDE the transaction: a retried attempt (a concurrent submission or
    // verification wrote this order) must judge the current state, not the one read before the upload.
    const current = stamped ? await orderRepository.findOne({ where: { _id: order._id } }) : order;
    if (stamped) {
      const refusal = stampedRefusal(current);
      if (refusal) throw new ConflictError(refusal);
      // The total may have been lowered (an edit) while the receipt was uploading: the claim must fit the total as it is NOW.
      amountClaimed = parsePaymentAmount(input.amount, current.total, "amount");
    }

    const proof = await paymentProofRepository.save({
      orderId: order._id,
      submittedAt: now,
      asset: {
        publicId: uploaded.publicId,
        format: uploaded.format,
        bytes: uploaded.bytes,
        mimeType: file.mimeType,
        filename: file.filename,
      },
      status: "SUBMITTED",
      ...(amountClaimed ? { amountClaimed } : {}),
    });

    assertPaymentTransition(current.payment.status, "SUBMITTED", undefined, stamped);

    if (stamped) {
      // Guarded on the status just read (and on the order not having been cancelled in between): a concurrent
      // submission that got here first has already moved it to SUBMITTED, so this matches nothing and the whole
      // transaction — proof row included — rolls back.
      const moved = await orderRepository.updateAtomic(
        { _id: order._id, "payment.status": current.payment.status, status: { $ne: "CANCELLED" } },
        { $set: { "payment.status": "SUBMITTED" } },
        { skipThrowError: true }
      );
      if (!moved) throw new ConflictError("This order changed while the receipt was being submitted. Please check its payment status and try again.");
    } else {
      await orderRepository.updateAtomic({ _id: order._id }, { $set: { "payment.status": "SUBMITTED" } }, { skipThrowError: true });
    }

    await appendOrderTimelineEntry(order._id, {
      type: timelineEventForPaymentStatus("SUBMITTED")!,
      at: now,
      actorType: "CUSTOMER",
      actorId: customer ? new mongoose.Types.ObjectId(customer._id) : undefined,
      ...(amountClaimed ? { metadata: { amountClaimed: amountClaimed.toFixed(2) } } : {}),
    });

    return tx.complete({
      proofId: proof._id.toString(),
      submittedAt: proof.submittedAt,
      paymentStatus: "SUBMITTED" as const,
    });
  });
}

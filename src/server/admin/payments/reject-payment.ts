import { ConflictError, ValidationFailedError } from "@kira-joo/backend-toolkit-core";
import { withTransaction } from "@kira-joo/backend-toolkit-mongoose";
import { SortOrder, ZERO, sum } from "@kira-joo/toolkit-common";
import mongoose from "mongoose";
import { orderRepository, paymentProofRepository } from "../../core/repositories";
import { appendOrderTimelineEntry } from "../../commerce/order-timeline";
import { backOffBeforeRetry, CONTENDED_MAX_RETRIES } from "../../core/transactions/contention-backoff";
import { assertPaymentTransition, timelineEventForPaymentStatus } from "../../engines/order-state/order-state-machine";
import { isPolicyOrder, policyPaymentStatus } from "../../engines/payment-policy/payment-policy";

export interface RejectPaymentInput {
  orderId: string;
  reason: string;
  staffId: string;
  now: Date;
  /** Payment-policy orders: the receipt being rejected. Defaults to the single pending receipt. Ignored for a legacy order. */
  proofId?: string;
}

/**
 * Rejects a submitted payment.
 *
 * **Legacy order** — `Order.payment.status` SUBMITTED → REJECTED (never a dead end: `order-state-machine.ts`'s own map
 * lets a rejected payment move back to AWAITING_PAYMENT/SUBMITTED once the customer resubmits). The matching
 * `PaymentProof` row is marked REJECTED with the reason, kept as its own row rather than overwritten — the next
 * submission creates a new row.
 *
 * **Payment-policy order** — the named (or the single pending) receipt is claimed with a filter on its pending status
 * and marked REJECTED with the reason. Money staff already verified is kept: the payment status is recomputed from it
 * (`policyPaymentStatus`), so an order with received money falls back to PARTIALLY_PAID (or stays VERIFIED), not to
 * REJECTED, and its `amountReceived` is untouched.
 */
export async function rejectPayment(input: RejectPaymentInput) {
  const { orderId, reason, staffId, now } = input;

  const order = await orderRepository.findOne({ where: { _id: orderId } });
  if (isPolicyOrder(order)) return rejectPolicyPayment(input);

  return withTransaction(async (tx) => {
    assertPaymentTransition(order.payment.status, "REJECTED", reason);

    await orderRepository.updateAtomic(
      { _id: order._id, "payment.status": order.payment.status },
      { $set: { "payment.status": "REJECTED", "payment.verification": { verifiedBy: staffId, verifiedAt: now, rejectionReason: reason } } }
    );

    await paymentProofRepository.updateAtomic(
      { orderId: order._id, status: "SUBMITTED" },
      { $set: { status: "REJECTED", reviewedBy: staffId, reviewedAt: now, rejectionReason: reason } },
      { skipThrowError: true }
    );

    await appendOrderTimelineEntry(order._id, {
      type: timelineEventForPaymentStatus("REJECTED")!,
      at: now,
      actorType: "STAFF",
      actorId: new mongoose.Types.ObjectId(staffId),
      reason,
    });

    const updated = await orderRepository.findOne({ where: { _id: order._id } });
    return tx.complete(updated);
  });
}

async function rejectPolicyPayment(input: RejectPaymentInput) {
  const { orderId, reason, staffId, now } = input;
  if (input.proofId !== undefined && !mongoose.isValidObjectId(input.proofId)) {
    throw new ValidationFailedError([{ field: "proofId", messages: ["proofId must be a valid receipt id."] }]);
  }
  const staffObjectId = new mongoose.Types.ObjectId(staffId);

  return withTransaction(async (tx) => {
    await backOffBeforeRetry(tx.attempt);
    const order = await orderRepository.findOne({ where: { _id: orderId } });
    if (!reason.trim()) throw new ConflictError("Rejecting a payment requires a reason.");

    let proofId: mongoose.Types.ObjectId;
    if (input.proofId) {
      proofId = new mongoose.Types.ObjectId(input.proofId);
    } else {
      const pending = await paymentProofRepository.findAll({ where: { orderId: order._id, status: "SUBMITTED" }, sort: { field: "submittedAt", order: SortOrder.DESC } });
      if (pending.length === 0) throw new ConflictError("This order has no receipt waiting for review.");
      if (pending.length > 1) throw new ValidationFailedError([{ field: "proofId", messages: ["More than one receipt is pending — name the one to reject."] }]);
      proofId = pending[0]!._id as mongoose.Types.ObjectId;
    }

    const claimed = await paymentProofRepository.updateAtomic(
      { _id: proofId, orderId: order._id, status: "SUBMITTED" },
      { $set: { status: "REJECTED", reviewedBy: staffObjectId, reviewedAt: now, rejectionReason: reason } },
      { skipThrowError: true }
    );
    if (!claimed) throw new ConflictError("This receipt was already reviewed, or does not belong to this order.");

    const verified = await paymentProofRepository.findAll({ where: { orderId: order._id, status: "VERIFIED" } });
    const amountReceived = sum(verified.map((proof) => proof.amountVerified ?? ZERO));
    const stillPending = await paymentProofRepository.count({ where: { orderId: order._id, status: "SUBMITTED" } });
    const nextStatus = policyPaymentStatus({ hasPendingProof: stillPending > 0, amountReceived, total: order.total, lastProofRejected: true });
    // Another receipt may still be pending (status stays SUBMITTED); otherwise the edge must exist on the policy map.
    if (nextStatus !== order.payment.status) assertPaymentTransition(order.payment.status, nextStatus, reason, true);

    const written = await orderRepository.updateAtomic(
      { _id: order._id, "payment.status": order.payment.status },
      { $set: { "payment.status": nextStatus, "payment.amountReceived": amountReceived, "payment.verification": { verifiedBy: staffObjectId, verifiedAt: now, rejectionReason: reason } } },
      { skipThrowError: true }
    );
    if (!written) throw new ConflictError("This order's payment changed while it was being reviewed. Reload and try again.");

    await appendOrderTimelineEntry(order._id, {
      type: "PAYMENT_REJECTED",
      at: now,
      actorType: "STAFF",
      actorId: staffObjectId,
      reason,
      metadata: { proofId: proofId.toString(), amountReceived: amountReceived.toFixed(2) },
    });

    const updated = await orderRepository.findOne({ where: { _id: order._id } });
    return tx.complete(updated);
  }, { maxRetries: CONTENDED_MAX_RETRIES });
}

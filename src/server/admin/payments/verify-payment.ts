import { ConflictError, ValidationFailedError } from "@kira-joo/backend-toolkit-core";
import { withTransaction } from "@kira-joo/backend-toolkit-mongoose";
import { ZERO, sum } from "@kira-joo/toolkit-common";
import mongoose from "mongoose";
import { orderRepository, paymentProofRepository } from "../../core/repositories";
import { appendOrderTimelineEntry } from "../../commerce/order-timeline";
import { backOffBeforeRetry, CONTENDED_MAX_RETRIES } from "../../core/transactions/contention-backoff";
import { assertPaymentTransition, timelineEventForPaymentStatus } from "../../engines/order-state/order-state-machine";
import { parsePaymentAmount } from "../../engines/payment-policy/payment-amount";
import { isPolicyOrder, policyPaymentStatus } from "../../engines/payment-policy/payment-policy";

export interface VerifyPaymentInput {
  orderId: string;
  staffId: string;
  now: Date;
  /** Deposit-policy orders: the specific receipt being verified. Ignored for a legacy order. */
  proofId?: string;
  /** Deposit-policy orders: the amount staff verified against that receipt (decimal string, > 0, at most the order total). Ignored for a legacy order. */
  amount?: string;
}

/**
 * Verifies a submitted payment.
 *
 * **Legacy (unstamped) order** — `Order.payment.status` SUBMITTED → VERIFIED, and the matching `PaymentProof` row moves
 * SUBMITTED → VERIFIED alongside it, both attributed to the same staff actor. Exactly as before; the body is ignored.
 *
 * **Deposit-policy order** — staff verify a specific receipt for a specific amount, which may be less than the order
 * total (a partial payment). In ONE transaction:
 *   1. the proof is CLAIMED with a filter on `{ _id, orderId, status: "SUBMITTED" }` — a receipt already reviewed (or
 *      one that belongs to another order) matches nothing and the verification is refused as a conflict. That filter
 *      is the duplicate-count guard: two verifications of the same receipt can never both count;
 *   2. the order's `amountReceived` is REWRITTEN as the Decimal sum of every VERIFIED proof's `amountVerified` — never
 *      incremented, so it cannot drift from the proofs it summarises;
 *   3. the payment status is recomputed from the verified money (`policyPaymentStatus`): VERIFIED once the total is
 *      covered, PARTIALLY_PAID before;
 *   4. the timeline records the amount verified now and the total received.
 *
 * **Concurrency.** Two staff verifying two different receipts of one order claim different proof rows, so those writes
 * do not conflict — but both then write the SAME order document. MongoDB aborts the loser with a write conflict, the
 * transaction re-runs, and its re-sum reads the winner's committed proof: the order ends at the true sum, not at
 * whichever attempt wrote last. The order is read inside the transaction so a re-run sees fresh state.
 */
export async function verifyPayment(input: VerifyPaymentInput) {
  const { orderId, staffId, now } = input;

  const order = await orderRepository.findOne({ where: { _id: orderId } });
  if (isPolicyOrder(order)) return verifyPolicyPayment(input);

  return withTransaction(async (tx) => {
    assertPaymentTransition(order.payment.status, "VERIFIED");

    await orderRepository.updateAtomic(
      { _id: order._id, "payment.status": order.payment.status },
      { $set: { "payment.status": "VERIFIED", "payment.verification": { verifiedBy: staffId, verifiedAt: now } } }
    );

    await paymentProofRepository.updateAtomic(
      { orderId: order._id, status: "SUBMITTED" },
      { $set: { status: "VERIFIED", reviewedBy: staffId, reviewedAt: now } },
      { skipThrowError: true }
    );

    await appendOrderTimelineEntry(order._id, {
      type: timelineEventForPaymentStatus("VERIFIED")!,
      at: now,
      actorType: "STAFF",
      actorId: new mongoose.Types.ObjectId(staffId),
    });

    const updated = await orderRepository.findOne({ where: { _id: order._id } });
    return tx.complete(updated);
  });
}

async function verifyPolicyPayment(input: VerifyPaymentInput) {
  const { orderId, staffId, now } = input;
  if (!input.proofId || !mongoose.isValidObjectId(input.proofId)) {
    throw new ValidationFailedError([{ field: "proofId", messages: ["proofId is required — name the receipt being verified."] }]);
  }
  const proofId = new mongoose.Types.ObjectId(input.proofId);
  const staffObjectId = new mongoose.Types.ObjectId(staffId);

  return withTransaction(async (tx) => {
    await backOffBeforeRetry(tx.attempt);
    // Read in the transaction: a re-run after a write conflict must see what the winner committed.
    const order = await orderRepository.findOne({ where: { _id: orderId } });
    const amount = parsePaymentAmount(input.amount, order.total, "amount");

    const claimed = await paymentProofRepository.updateAtomic(
      { _id: proofId, orderId: order._id, status: "SUBMITTED" },
      { $set: { status: "VERIFIED", amountVerified: amount, reviewedBy: staffObjectId, reviewedAt: now } },
      { skipThrowError: true }
    );
    if (!claimed) throw new ConflictError("This receipt was already reviewed, or does not belong to this order.");

    const verified = await paymentProofRepository.findAll({ where: { orderId: order._id, status: "VERIFIED" } });
    const amountReceived = sum(verified.map((proof) => proof.amountVerified ?? ZERO));
    const stillPending = await paymentProofRepository.count({ where: { orderId: order._id, status: "SUBMITTED" } });
    const nextStatus = policyPaymentStatus({ hasPendingProof: stillPending > 0, amountReceived, total: order.total, lastProofRejected: false });
    // Another receipt may still be pending (status stays SUBMITTED); otherwise the edge must exist on the policy map.
    if (nextStatus !== order.payment.status) assertPaymentTransition(order.payment.status, nextStatus, undefined, true);

    const written = await orderRepository.updateAtomic(
      { _id: order._id, "payment.status": order.payment.status },
      { $set: { "payment.status": nextStatus, "payment.amountReceived": amountReceived, "payment.verification": { verifiedBy: staffObjectId, verifiedAt: now } } },
      { skipThrowError: true }
    );
    if (!written) throw new ConflictError("This order's payment changed while it was being verified. Reload and try again.");

    await appendOrderTimelineEntry(order._id, {
      type: "PAYMENT_VERIFIED",
      at: now,
      actorType: "STAFF",
      actorId: staffObjectId,
      metadata: { proofId: proofId.toString(), amountVerified: amount.toFixed(2), amountReceived: amountReceived.toFixed(2) },
    });

    const updated = await orderRepository.findOne({ where: { _id: order._id } });
    return tx.complete(updated);
  }, { maxRetries: CONTENDED_MAX_RETRIES });
}

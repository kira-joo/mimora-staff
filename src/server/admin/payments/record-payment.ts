import { ConflictError, ValidationFailedError } from "@kira-joo/backend-toolkit-core";
import { withTransaction } from "@kira-joo/backend-toolkit-mongoose";
import { ZERO, sum, toMoney, type Money } from "@kira-joo/toolkit-common";
import mongoose from "mongoose";
import { appendOrderTimelineEntry } from "../../commerce/order-timeline";
import type { OrderSchema } from "../../commerce/order.schema";
import { orderRepository, paymentProofRepository } from "../../core/repositories";
import { backOffBeforeRetry, CONTENDED_MAX_RETRIES } from "../../core/transactions/contention-backoff";
import { assertRecordedPaymentTransition } from "../../engines/order-state/order-state-machine";
import { manualPaymentNoteRequired, type ManualPaymentMethod } from "../../engines/payment-policy/manual-payment";
import { parsePaymentAmount } from "../../engines/payment-policy/payment-amount";
import { isPolicyOrder, paymentSummary, policyPaymentStatus } from "../../engines/payment-policy/payment-policy";

export interface RecordPaymentInput {
  orderId: string;
  staffId: string;
  now: Date;
  method: ManualPaymentMethod;
  /** Decimal string. */
  amount: string;
  /** Staff-only; required for `OTHER`. */
  note?: string;
}

const verifiedSum = async (orderId: mongoose.Types.ObjectId): Promise<Money> =>
  sum((await paymentProofRepository.findAll({ where: { orderId, status: "VERIFIED" } })).map((proof) => proof.amountVerified ?? ZERO));

/**
 * Records a payment staff confirm themselves — cash in hand, a transfer they saw arrive — with no receipt from the
 * customer. In ONE transaction:
 *   1. a `PaymentProof` row is written already VERIFIED (`source: "STAFF"`, the method, the amount, no file), so the
 *      money is part of the one sum `amountReceived` is always rewritten from and a later receipt cannot wipe it;
 *   2. the order's `amountReceived` and payment status are recomputed from the verified rows, exactly as verifying a
 *      receipt does;
 *   3. the timeline records who, how much and how.
 *
 * The amount may be part of what is owed, never more than what is still unpaid. A legacy (unstamped) order has no
 * partial payments: the amount must be its total, and it moves to VERIFIED with no amount fields written, as it does
 * when its receipt is verified.
 *
 * `Order.payment.method` is NOT changed: it is what the customer chose at checkout. How the money really came is on the row.
 *
 * **Concurrency.** Everything is read inside the transaction and the order write is guarded on the status it was read
 * in. Two staff recording at once write the same order document, so the loser re-runs and is judged against what the
 * winner left unpaid: a payment recorded twice is refused rather than counted twice.
 */
export async function recordPayment(input: RecordPaymentInput) {
  const { orderId, now, method } = input;
  const staffId = new mongoose.Types.ObjectId(input.staffId);
  const note = input.note?.trim() || undefined;
  if (manualPaymentNoteRequired(method) && !note) {
    throw new ValidationFailedError([{ field: "note", messages: ["Say how it was paid when the method is Other."] }]);
  }

  return withTransaction(async (tx) => {
    await backOffBeforeRetry(tx.attempt);
    const order = await orderRepository.findOne({ where: { _id: orderId } });
    const policy = isPolicyOrder(order);
    if (order.status === "CANCELLED") throw new ConflictError("This order was cancelled, so no payment can be recorded on it.");
    // Judged before the amount: "already fully paid" is the useful answer, not "the amount must be at most 0.00".
    assertRecordedPaymentTransition(order.payment.status, "VERIFIED", policy);

    const before = policy ? await verifiedSum(order._id) : ZERO;
    const amount = parsePaymentAmount(input.amount, order.total, "amount");
    const unpaid = paymentSummary({ total: order.total, amountReceived: before }).remainingBalance;
    if (amount.greaterThan(unpaid)) {
      throw new ValidationFailedError([{ field: "amount", messages: [`amount cannot be more than what is still unpaid (EGP ${unpaid.toFixed(2)}).`] }]);
    }
    if (!policy && !amount.equals(toMoney(order.total))) {
      throw new ValidationFailedError([{ field: "amount", messages: [`This order is paid as a whole — the amount must be its total (EGP ${toMoney(order.total).toFixed(2)}).`] }]);
    }

    const row = await paymentProofRepository.save({
      orderId: order._id,
      submittedAt: now,
      source: "STAFF",
      method,
      ...(note ? { note } : {}),
      status: "VERIFIED",
      amountVerified: amount,
      reviewedBy: staffId,
      reviewedAt: now,
    });

    const amountReceived = policy ? await verifiedSum(order._id) : amount;
    const nextStatus: OrderSchema["payment"]["status"] = policy
      ? policyPaymentStatus({ hasPendingProof: false, amountReceived, total: order.total, lastProofRejected: false })
      : "VERIFIED";
    assertRecordedPaymentTransition(order.payment.status, nextStatus, policy);

    const written = await orderRepository.updateAtomic(
      { _id: order._id, "payment.status": order.payment.status, status: { $ne: "CANCELLED" } },
      {
        $set: {
          "payment.status": nextStatus,
          ...(policy ? { "payment.amountReceived": amountReceived } : {}),
          "payment.verification": { verifiedBy: staffId, verifiedAt: now },
        },
      },
      { skipThrowError: true }
    );
    if (!written) throw new ConflictError("This order's payment changed while it was being recorded. Reload and try again.");

    await appendOrderTimelineEntry(order._id, {
      type: "PAYMENT_VERIFIED",
      at: now,
      actorType: "STAFF",
      actorId: staffId,
      metadata: {
        proofId: row._id.toString(),
        source: "STAFF",
        method,
        amountVerified: amount.toFixed(2),
        amountReceived: amountReceived.toFixed(2),
        ...(note ? { note } : {}),
      },
    });

    const updated = await orderRepository.findOne({ where: { _id: order._id } });
    return tx.complete(updated);
  }, { maxRetries: CONTENDED_MAX_RETRIES });
}

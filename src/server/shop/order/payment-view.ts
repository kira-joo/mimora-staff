import type { LocalizedString, Money } from "@kira-joo/toolkit-common";
import type { OrderSchema } from "../../commerce/order.schema";
import type { PaymentProofSchema } from "../../commerce/payment-proof.schema";
import { policyPaymentFields } from "../../engines/payment-policy/payment-policy";
import type { OrderPaymentView } from "./order.types";

/** Statuses in which the customer still has something to do about the payment — only then are the destination and instructions shown. */
const PAYABLE_STATUSES: ReadonlySet<OrderSchema["payment"]["status"]> = new Set(["AWAITING_PAYMENT", "SUBMITTED", "REJECTED", "PARTIALLY_PAID"]);

/** The proof fields a customer is shown — never the receipt itself. */
export type ProofForCustomerView = Pick<PaymentProofSchema, "submittedAt" | "source" | "status" | "amountClaimed" | "amountVerified" | "reviewedAt" | "rejectionReason">;

/**
 * The customer-facing payment block of an order. `rejectionReason` is present
 * only while the payment sits in REJECTED (MDS §13: a rejected proof reopens
 * submission with the staff's reason shown); `destination`/`instructions` are
 * the values frozen on the order at placement, so the payment screen can say
 * "pay X to Y" even after the merchant edits their settings.
 *
 * An order placed under the payment policy additionally carries the verified amount, what is still
 * outstanding and its proof history (oldest first, `proofs`). A legacy order gets none of those keys.
 */
export function buildPaymentView(payment: OrderSchema["payment"], total: Money, proofs: readonly ProofForCustomerView[] = []): OrderPaymentView {
  const view: OrderPaymentView = { method: payment.method, status: payment.status };

  if (payment.status === "REJECTED" && payment.verification?.rejectionReason) {
    view.rejectionReason = payment.verification.rejectionReason;
  }
  if (PAYABLE_STATUSES.has(payment.status)) {
    if (payment.destinationSnapshot) view.destination = payment.destinationSnapshot;
    if (payment.instructionsSnapshot) view.instructions = payment.instructionsSnapshot as LocalizedString;
  }

  const policy = policyPaymentFields(payment, total);
  if (policy) {
    Object.assign(view, policy);
    // `proofs` is the history of receipts the CUSTOMER sent. A payment staff recorded without one is not theirs to recognise
    // there; it reaches them where money belongs — in `amountReceived`, the balance and the status.
    view.proofs = proofs
      .filter((proof) => proof.source !== "STAFF")
      .sort((a, b) => a.submittedAt.getTime() - b.submittedAt.getTime())
      .map((proof) => ({
        submittedAt: proof.submittedAt,
        status: proof.status,
        ...(proof.amountClaimed ? { amountClaimed: proof.amountClaimed.toFixed(2) } : {}),
        ...(proof.amountVerified ? { amountVerified: proof.amountVerified.toFixed(2) } : {}),
        ...(proof.reviewedAt ? { reviewedAt: proof.reviewedAt } : {}),
        ...(proof.status === "REJECTED" && proof.rejectionReason ? { rejectionReason: proof.rejectionReason } : {}),
      }));
  }
  return view;
}

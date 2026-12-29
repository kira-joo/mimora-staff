import { MethodType, type Endpoint, type PaginatedResponse } from "@kira-joo/frontend-toolkit-core";
import type { PolicyPaymentFields } from "src/api/orders.endpoints";
import type { ManualPaymentMethod } from "src/server/engines/payment-policy/manual-payment";

export interface RecordPaymentBody {
  method: ManualPaymentMethod;
  amount: string;
  note?: string;
}

/** One payment awaiting review, as GET /admin/payments/queue answers it (wire types). */
export interface PaymentQueueItem extends Partial<PolicyPaymentFields> {
  orderId: string;
  orderNumber: string;
  placedAt: string;
  method: string;
  expectedAmount: string;
  destinationSnapshot?: { accountName?: string; number?: string; handle?: string };
  /** The proof, with a short-lived signed URL (5 minutes) minted per request behind the same permission. */
  proof?: { proofId: string; submittedAt: string; signedUrl: string };
  /** The receipt awaiting a decision (no link): what staff verify an amount against. `amountClaimed` is only what the customer says. */
  pendingProof?: { proofId: string; amountClaimed?: string; submittedAt: string };
  /** Waited longer than the method's verificationWindowMinutes — a triage flag only; nothing happens automatically. */
  overdue: boolean;
  verificationWindowMinutes?: number;
}

export interface PaymentQueueQuery {
  page?: number;
  limit?: number;
  sortBy?: string;
  sortOrder?: string;
  /** Satisfies `Endpoint`'s `Record<string, unknown>` query constraint while keeping the named fields above. */
  [key: string]: unknown;
}

const ADMIN = "/admin";

export const paymentQueueEndpoint: Endpoint<{ query: PaymentQueueQuery; returnType: PaginatedResponse<PaymentQueueItem> }> = {
  url: `${ADMIN}/payments/queue`,
  methodType: MethodType.GET,
};

export const verifyPaymentEndpoint: Endpoint<{
  params: { id: string };
  /** Payment-policy orders: both required (`amount` is a decimal string, > 0 and at most the order total). A legacy order is verified with no body. */
  body: { proofId?: string; amount?: string };
  returnType: unknown;
}> = {
  url: `${ADMIN}/orders/:id/payment/verify`,
  methodType: MethodType.PUT,
};

/** A payment staff confirm themselves, with no receipt: cash, or money they saw arrive. Needs an `Idempotency-Key` header. */
export const recordPaymentEndpoint: Endpoint<{
  params: { id: string };
  /** `amount` is a decimal string, at most what is still unpaid. `note` is staff-only, and required when `method` is OTHER. */
  body: RecordPaymentBody;
  returnType: unknown;
}> = {
  url: `${ADMIN}/orders/:id/payment/record`,
  methodType: MethodType.PUT,
};

export const rejectPaymentEndpoint: Endpoint<{
  params: { id: string };
  /** `proofId` defaults to the single pending receipt (payment-policy orders). */
  body: { reason: string; proofId?: string };
  returnType: unknown;
}> = {
  url: `${ADMIN}/orders/:id/payment/reject`,
  methodType: MethodType.PUT,
};

export const refundPaymentEndpoint: Endpoint<{
  params: { id: string };
  /** `reference` is mandatory (D-12). Every write here also needs an `Idempotency-Key` header. */
  body: { amount: string; reason?: string; reference: string };
  returnType: unknown;
}> = {
  url: `${ADMIN}/orders/:id/payment/refund`,
  methodType: MethodType.PUT,
};

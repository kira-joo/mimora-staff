import { ZERO, toMoney, type Money } from "@kira-joo/toolkit-common";
import type { PaymentStatus } from "../order-state/order-state.types";

/**
 * Mimora's payment policy: a new order is paid by InstaPay or Vodafone Cash, the customer uploads a receipt, and staff
 * verify the amount actually received. Staff have full discretion over how much must be verified before confirming —
 * there is no percentage and no minimum; only that SOME money has been verified (see {@link policyConfirmable}).
 * Pure functions only — the same ones verification, the transition guard, edit and every read model call, so the rule
 * has one answer.
 *
 * An order carries the policy only when placement stamped `payment.policy`. An unstamped (legacy) order is never
 * evaluated here: every caller branches on {@link isPolicyOrder} first and keeps its old behaviour untouched.
 *
 * The stamp value is an identifier, not a rule: "DEPOSIT_50_V1" was the first version of the policy and is kept
 * unchanged so orders already stamped with it, and the storefront that compares it, stay valid. It now marks a
 * "proof-required InstaPay / Vodafone Cash order"; no 50% deposit is computed, stored or enforced for it.
 */
export const PAYMENT_POLICY_VERSION = "DEPOSIT_50_V1";

/** The only methods a NEW order can be placed with. */
export const ACCEPTED_PAYMENT_METHODS = ["INSTAPAY", "VODAFONE_CASH"] as const;
export type AcceptedPaymentMethod = (typeof ACCEPTED_PAYMENT_METHODS)[number];

export interface PaymentSummary {
  /** What is still unpaid of the whole order: `max(total − received, 0)`. */
  remainingBalance: Money;
  /** What was received beyond the total: `max(received − total, 0)`. */
  overpaid: Money;
}

const atLeastZero = (value: Money): Money => (value.lessThan(0) ? ZERO : value);

export function paymentSummary(input: { total: Money; amountReceived: Money }): PaymentSummary {
  const total = toMoney(input.total);
  const received = toMoney(input.amountReceived);
  return { remainingBalance: atLeastZero(total.minus(received)), overpaid: atLeastZero(received.minus(total)) };
}

/**
 * The one confirmation rule for a stamped order (payment-status refusals such as REFUNDED are the state machine's):
 * staff have verified SOME money, or there is nothing to pay. No percentage, no minimum, no remaining-balance check.
 * `amountReceived` only grows when staff verify a receipt or record a payment themselves, so an uploaded-but-unverified receipt never counts.
 */
export function policyConfirmable(input: { amountReceived: Money; total: Money }): boolean {
  return toMoney(input.amountReceived).greaterThan(0) || !toMoney(input.total).greaterThan(0);
}

/** The customer/staff-facing sentence for a refused confirmation. */
export const NO_VERIFIED_PAYMENT_MESSAGE = "No payment has been verified yet — verify a receipt or record a payment before confirming.";

/**
 * The payment status a stamped order has, derived from what staff have verified — never from what a customer says.
 * A pending proof always reads SUBMITTED; otherwise the verified money decides. `REFUNDED` is not derived here: only
 * the refund route sets it, and it is sticky (callers never recompute over it).
 */
export function policyPaymentStatus(input: { hasPendingProof: boolean; amountReceived: Money; total: Money; lastProofRejected: boolean }): PaymentStatus {
  if (input.hasPendingProof) return "SUBMITTED";
  const received = toMoney(input.amountReceived);
  if (received.greaterThan(0) && received.greaterThanOrEqualTo(toMoney(input.total))) return "VERIFIED";
  if (received.greaterThan(0)) return "PARTIALLY_PAID";
  if (input.lastProofRejected) return "REJECTED";
  return "AWAITING_PAYMENT";
}

/** True for an order placed under this policy (any truthy `payment.policy` stamp). */
export function isPolicyOrder(order: { payment: { policy?: string | null } }): boolean {
  return Boolean(order.payment.policy);
}

/**
 * What `assertTransition` needs to judge an order placed under the policy: its verified money and its total.
 * `undefined` for a legacy order, which `assertTransition` then judges by payment status alone, as it always did.
 */
export function transitionPolicyContext(order: { total?: Money | null; payment: { policy?: string | null; amountReceived?: Money | null } }): { amountReceived: Money; total: Money } | undefined {
  if (!isPolicyOrder(order)) return undefined;
  return { amountReceived: toMoney(order.payment.amountReceived ?? ZERO), total: toMoney(order.total ?? ZERO) };
}

/**
 * The stamped payment fields as they travel on the wire (decimal strings), shared by the customer order view, the
 * admin order detail, the payments queue and the invoice. Absent for an unstamped order, which is how a client tells
 * the two apart.
 */
export interface PolicyPaymentFields {
  policy: typeof PAYMENT_POLICY_VERSION;
  amountReceived: string;
  remainingBalance: string;
  overpaid: string;
}

export function policyPaymentFields(payment: { policy?: string | null; amountReceived?: Money | null }, total: Money): PolicyPaymentFields | undefined {
  if (!payment.policy) return undefined;
  const amountReceived = toMoney(payment.amountReceived ?? ZERO);
  const summary = paymentSummary({ total, amountReceived });
  return {
    policy: PAYMENT_POLICY_VERSION,
    amountReceived: amountReceived.toFixed(2),
    remainingBalance: summary.remainingBalance.toFixed(2),
    overpaid: summary.overpaid.toFixed(2),
  };
}

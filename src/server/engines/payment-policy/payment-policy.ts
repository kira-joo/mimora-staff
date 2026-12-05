import { ZERO, toMoney, type Money } from "@kira-joo/toolkit-common";
import type { PaymentStatus } from "../order-state/order-state.types";

/**
 * Mimora's payment policy: a deposit of at least half the order total, rounded UP to the next multiple of EGP 5,
 * paid by InstaPay or Vodafone Cash and verified by staff. Pure functions only — the same ones the quote, placement,
 * verification, transition guard, edit and every read model call, so "how much is the deposit" has one answer.
 *
 * An order carries the policy only when placement stamped `payment.policy`. An unstamped (legacy) order is never
 * evaluated here: every caller branches on {@link isPolicyOrder} first and keeps its old behaviour untouched.
 */
export const PAYMENT_POLICY_VERSION = "DEPOSIT_50_V1";

/** The only methods a NEW order can be placed with. */
export const ACCEPTED_PAYMENT_METHODS = ["INSTAPAY", "VODAFONE_CASH"] as const;
export type AcceptedPaymentMethod = (typeof ACCEPTED_PAYMENT_METHODS)[number];

/** The deposit is rounded up to a multiple of this many EGP. */
const DEPOSIT_STEP = 5;

/**
 * The deposit for an order total: half the total, rounded UP to the next multiple of 5.
 * 102 → 105, 105 → 105, 106 → 110, 110 → 110, 0 → 0, 100.01 → 55.
 *
 * Decimal end to end, and every division is by a divisor that terminates in base 10 (2, 5), so there is no float
 * and no rounding before the one ceiling. The result is never below 50% of the total.
 */
export function requiredDeposit(total: Money): Money {
  const money = toMoney(total);
  if (!money.greaterThan(0)) return ZERO;
  return money.div(2).div(DEPOSIT_STEP).ceil().mul(DEPOSIT_STEP);
}

export interface DepositSummary {
  /** What is still needed to reach the deposit: `max(deposit − received, 0)`. */
  depositOutstanding: Money;
  /** What is still unpaid of the whole order: `max(total − received, 0)`. */
  remainingBalance: Money;
  /** What was received beyond the total: `max(received − total, 0)`. */
  overpaid: Money;
  depositMet: boolean;
}

const atLeastZero = (value: Money): Money => (value.lessThan(0) ? ZERO : value);

export function depositSummary(input: { total: Money; depositRequired: Money; amountReceived: Money }): DepositSummary {
  const total = toMoney(input.total);
  const deposit = toMoney(input.depositRequired);
  const received = toMoney(input.amountReceived);
  return {
    depositOutstanding: atLeastZero(deposit.minus(received)),
    remainingBalance: atLeastZero(total.minus(received)),
    overpaid: atLeastZero(received.minus(total)),
    depositMet: received.greaterThanOrEqualTo(deposit),
  };
}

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
 * What `assertTransition` needs to judge an order placed under the policy: its deposit and its verified money.
 * `undefined` for a legacy order, which `assertTransition` then judges by payment status alone, as it always did.
 */
export function transitionPolicyContext(order: { payment: { policy?: string | null; depositRequired?: Money | null; amountReceived?: Money | null } }): { depositRequired: Money; amountReceived: Money } | undefined {
  if (!isPolicyOrder(order)) return undefined;
  return { depositRequired: toMoney(order.payment.depositRequired ?? ZERO), amountReceived: toMoney(order.payment.amountReceived ?? ZERO) };
}

/** The customer/staff-facing sentence for a refused confirmation. EGP is the store currency; the amounts are exact. */
export function depositShortfallMessage(depositRequired: Money, amountReceived: Money): string {
  return `The required deposit (EGP ${toMoney(depositRequired).toFixed(2)}) has not been verified — EGP ${toMoney(amountReceived).toFixed(2)} verified so far.`;
}

/**
 * The stamped payment fields as they travel on the wire (decimal strings), shared by the customer order view, the
 * admin order detail, the payments queue and the invoice. Absent for an unstamped order, which is how a client tells
 * the two apart.
 */
export interface PolicyPaymentFields {
  policy: typeof PAYMENT_POLICY_VERSION;
  depositRequired: string;
  amountReceived: string;
  depositOutstanding: string;
  remainingBalance: string;
  overpaid: string;
  depositMet: boolean;
}

export function policyPaymentFields(
  payment: { policy?: string | null; depositRequired?: Money | null; amountReceived?: Money | null },
  total: Money
): PolicyPaymentFields | undefined {
  if (!payment.policy) return undefined;
  const depositRequired = toMoney(payment.depositRequired ?? ZERO);
  const amountReceived = toMoney(payment.amountReceived ?? ZERO);
  const summary = depositSummary({ total, depositRequired, amountReceived });
  return {
    policy: PAYMENT_POLICY_VERSION,
    depositRequired: depositRequired.toFixed(2),
    amountReceived: amountReceived.toFixed(2),
    depositOutstanding: summary.depositOutstanding.toFixed(2),
    remainingBalance: summary.remainingBalance.toFixed(2),
    overpaid: summary.overpaid.toFixed(2),
    depositMet: summary.depositMet,
  };
}

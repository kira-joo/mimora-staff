import { toMoney } from "@kira-joo/toolkit-common";
import { policyConfirmable } from "src/server/engines/payment-policy/payment-policy";
import type { PolicyPaymentFields } from "src/api/orders.endpoints";
import { paymentMethodLabel } from "src/features/status/status-vocabulary";
import { MONEY_INPUT_MESSAGE, MONEY_INPUT_PATTERN } from "src/common/format/money-input";

/*
 * What staff read about a payment-policy order. Pure and string-in/string-out: money arrives as decimal strings and
 * is compared with Decimal, never a float. Every function takes the payment block and answers `undefined` / nothing
 * for a legacy order (no `policy`), so a caller can render these unconditionally and a legacy order shows exactly
 * what it always did.
 */

type MoneyFormat = (value: string) => string;

/** The payment block's policy fields, present only on an order placed under the payment policy. */
export type DepositFields = PolicyPaymentFields;

/** The policy fields of a payment block, or `undefined` for a legacy order — the one place the two are told apart. */
export function depositFieldsOf(payment: Partial<PolicyPaymentFields> | undefined): DepositFields | undefined {
  if (!payment?.policy) return undefined;
  return {
    policy: payment.policy,
    amountReceived: payment.amountReceived ?? "0.00",
    remainingBalance: payment.remainingBalance ?? "0.00",
    overpaid: payment.overpaid ?? "0.00",
  };
}

const positive = (value: string): boolean => toMoney(value).greaterThan(0);

/**
 * Whether Confirm may be taken for a stamped order, from the strings the wire carries — the one server rule
 * (`policyConfirmable`: some money verified, or nothing to pay), not a second copy of it. `undefined` for a legacy order.
 */
export function confirmableOf(fields: DepositFields | undefined, total: string): { confirmable: boolean } | undefined {
  if (!fields) return undefined;
  return { confirmable: policyConfirmable({ amountReceived: toMoney(fields.amountReceived), total: toMoney(total) }) };
}

export interface DepositRow {
  key: "total" | "amountReceived" | "remainingBalance" | "overpaid";
  label: string;
  amount: string;
  /** The row to read first: what is still outstanding. */
  emphasis?: boolean;
}

/**
 * The figures of the payment panel, in reading order: order total, amount received, remaining balance. "Overpaid"
 * only appears when money beyond the total was verified, so a normal order is not littered with a zero row.
 */
export function depositRows(fields: DepositFields, total: string): DepositRow[] {
  const rows: DepositRow[] = [
    { key: "total", label: "Order total", amount: total },
    { key: "amountReceived", label: "Amount received", amount: fields.amountReceived },
    { key: "remainingBalance", label: "Remaining balance", amount: fields.remainingBalance },
  ];
  if (positive(fields.overpaid)) rows.push({ key: "overpaid", label: "Overpaid", amount: fields.overpaid });
  return rows;
}

/**
 * Why Confirm cannot be taken yet: no payment has been verified. A short neutral hint — text and icon carry it, never
 * colour alone. Nothing for a legacy order or once any amount is verified. (The server refuses the same step with its
 * own 409 message.) There is no minimum amount: staff decide how much must be verified before confirming.
 */
export function confirmGateNote(fields: DepositFields | undefined, total: string): string | undefined {
  const gate = confirmableOf(fields, total);
  if (!gate || gate.confirmable) return undefined;
  return "Verify a receipt or record a payment before confirming.";
}

/**
 * The remaining balance, informationally. The customer is asked to transfer it before shipping; it is never a gate on
 * processing or shipping — staff are not blocked by it, so this is a note and never a disabled button.
 */
export function remainingBalanceNote(fields: DepositFields | undefined, money: MoneyFormat): string | undefined {
  if (!fields || !positive(fields.remainingBalance)) return undefined;
  return `${money(fields.remainingBalance)} is still unpaid. It is requested from the customer before shipping; it does not block processing or shipping here.`;
}

/** The pending (not yet reviewed) receipt of a payment-policy order's proof history, if any. */
export function pendingProofOf<T extends { status: string }>(proofs: readonly T[] | undefined): T | undefined {
  return proofs?.find((proof) => proof.status === "SUBMITTED");
}

/** What the "Amount verified" input starts with: the customer's own claim — a suggestion staff confirm or correct. */
export function verifyAmountDefault(pending: { amountClaimed?: string } | undefined): string {
  return pending?.amountClaimed ?? "";
}

/**
 * Input check for "Amount verified": a decimal with at most two places, above zero and no more than the order total
 * (the server enforces the same and answers with a field error). `undefined` means it can be sent.
 */
export function verifyAmountError(raw: string, orderTotal: string): string | undefined {
  const value = raw.trim();
  if (!MONEY_INPUT_PATTERN.test(value)) return MONEY_INPUT_MESSAGE;
  const amount = toMoney(value);
  if (!amount.greaterThan(0)) return "The verified amount must be greater than zero.";
  if (amount.greaterThan(toMoney(orderTotal))) return "The verified amount cannot be more than the order total.";
  return undefined;
}

/**
 * The verify request body of a payment-policy order: the receipt and the amount staff confirmed. (A legacy order is
 * verified with no body at all, exactly as before, and never calls this.)
 */
export function verifyBody(proofId: string, amount: string): { proofId: string; amount: string } {
  return { proofId, amount: amount.trim() };
}

/** Reject body: `reason`, plus the receipt being rejected on a payment-policy order; a legacy order sends the reason alone. */
export function rejectBody(reason: string, proofId: string | undefined): { reason: string; proofId?: string } {
  return proofId ? { reason: reason.trim(), proofId } : { reason: reason.trim() };
}

/** A proof-history line: the claim, and what staff verified when they did. */
export function proofAmountsLine(proof: { amountClaimed?: string; amountVerified?: string }, money: MoneyFormat): string | undefined {
  const parts: string[] = [];
  if (proof.amountClaimed) parts.push(`Customer says ${money(proof.amountClaimed)}`);
  if (proof.amountVerified) parts.push(`verified ${money(proof.amountVerified)}`);
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

/** How a payment staff recorded themselves reads in the history, e.g. "Cash · recorded by staff, no receipt". Nothing for a customer's receipt. */
export function recordedPaymentLabel(row: { source?: string; method?: string }): string | undefined {
  return row.source === "STAFF" ? `${paymentMethodLabel(row.method ?? "OTHER")} · recorded by staff, no receipt` : undefined;
}

/** The timeline's extra line for such a payment, from the event's metadata. Any other event has none. */
export function recordedPaymentTimelineLine(entry: { type: string; metadata?: Record<string, unknown> }, money: MoneyFormat): string | undefined {
  const { source, method, amountVerified } = entry.metadata ?? {};
  if (entry.type !== "PAYMENT_VERIFIED" || source !== "STAFF" || typeof method !== "string" || typeof amountVerified !== "string") return undefined;
  return `${paymentMethodLabel(method)} · ${money(amountVerified)} · no receipt`;
}

/** The message under "Refund" for a payment-policy order: refunds are capped at what was actually received. */
export function refundCapNote(fields: DepositFields | undefined, money: MoneyFormat): string | undefined {
  if (!fields) return undefined;
  return `${money(fields.amountReceived)} has been received; a refund cannot exceed that less what was already refunded.`;
}

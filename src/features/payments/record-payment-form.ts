import { toMoney } from "@kira-joo/toolkit-common";
import type { RecordPaymentBody } from "src/api/payments.endpoints";
import { MONEY_INPUT_MESSAGE, MONEY_INPUT_PATTERN } from "src/common/format/money-input";
import { MANUAL_PAYMENT_METHODS, manualPaymentNoteRequired, type ManualPaymentMethod } from "src/server/engines/payment-policy/manual-payment";

export interface RecordPaymentValues {
  method: string;
  amount: string;
  note: string;
}

export interface RecordPaymentLimits {
  /** What is still unpaid, decimal string — the most that can be recorded. */
  unpaid: string;
  /** False for a legacy order, which is settled as a whole. */
  partial: boolean;
}

/** Field errors for the record-payment dialog. The server enforces the same rules; this only answers sooner. */
export function recordPaymentErrors(values: RecordPaymentValues, { unpaid, partial }: RecordPaymentLimits): Partial<Record<keyof RecordPaymentValues, string>> {
  const errors: Partial<Record<keyof RecordPaymentValues, string>> = {};
  if (!(MANUAL_PAYMENT_METHODS as readonly string[]).includes(values.method)) errors.method = "Choose how it was paid.";
  else if (manualPaymentNoteRequired(values.method) && !values.note.trim()) errors.note = "Say how it was paid.";

  const amount = values.amount.trim();
  if (!MONEY_INPUT_PATTERN.test(amount)) errors.amount = MONEY_INPUT_MESSAGE;
  else if (!toMoney(amount).greaterThan(0)) errors.amount = "The amount must be greater than zero.";
  else if (toMoney(amount).greaterThan(toMoney(unpaid))) errors.amount = "The amount cannot be more than what is still unpaid.";
  else if (!partial && !toMoney(amount).equals(toMoney(unpaid))) errors.amount = "This order is paid as a whole — enter its total.";
  return errors;
}

/** The request body; call it only once `recordPaymentErrors` is empty. */
export function recordPaymentBody(values: RecordPaymentValues): RecordPaymentBody {
  const note = values.note.trim();
  return { method: values.method as ManualPaymentMethod, amount: values.amount.trim(), ...(note ? { note } : {}) };
}

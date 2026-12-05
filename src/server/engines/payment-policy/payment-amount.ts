import { ValidationFailedError } from "@kira-joo/backend-toolkit-core";
import { toMoney, type Money } from "@kira-joo/toolkit-common";
import { MONEY_INPUT_PATTERN } from "../../../common/format/money-input";

/**
 * A payment amount a customer claims (receipt upload) or staff verify: a decimal string with at most two places,
 * greater than zero and no more than the order total. Refused as a field error on `field`, so the client can point at
 * the input. Never reads a float — the string goes straight to `Decimal`.
 */
export function parsePaymentAmount(raw: unknown, total: Money, field: string): Money {
  if (typeof raw !== "string" || !MONEY_INPUT_PATTERN.test(raw.trim())) {
    throw new ValidationFailedError([{ field, messages: [`${field} is required and must be a decimal amount with at most two decimal places, e.g. "250" or "249.99".`] }]);
  }
  const amount = toMoney(raw.trim());
  if (!amount.greaterThan(0)) {
    throw new ValidationFailedError([{ field, messages: [`${field} must be greater than zero.`] }]);
  }
  if (amount.greaterThan(toMoney(total))) {
    throw new ValidationFailedError([{ field, messages: [`${field} cannot be more than the order total (EGP ${toMoney(total).toFixed(2)}).`] }]);
  }
  return amount;
}

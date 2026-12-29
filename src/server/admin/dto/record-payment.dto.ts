import { Trim } from "@kira-joo/backend-toolkit-core";
import { IsIn, IsOptional, IsString, Matches, MaxLength } from "class-validator";
import { MONEY_INPUT_MESSAGE, MONEY_INPUT_PATTERN } from "../../../common/format/money-input";
import { MANUAL_PAYMENT_METHODS, MANUAL_PAYMENT_NOTE_MAX, type ManualPaymentMethod } from "../../engines/payment-policy/manual-payment";

/** Body of `PUT /api/admin/orders/:id/payment/record` — a payment staff confirm themselves, with no receipt. */
export class RecordPaymentDto {
  /** How the money was paid. May differ from the method the customer chose at checkout, which stays as it was. */
  @IsIn(MANUAL_PAYMENT_METHODS)
  method!: ManualPaymentMethod;

  /** Decimal string: > 0 and at most what is still unpaid (a legacy order: exactly its total). */
  @Matches(MONEY_INPUT_PATTERN, { message: MONEY_INPUT_MESSAGE })
  amount!: string;

  /** Staff-only. Required when `method` is OTHER. */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(MANUAL_PAYMENT_NOTE_MAX)
  note?: string;
}

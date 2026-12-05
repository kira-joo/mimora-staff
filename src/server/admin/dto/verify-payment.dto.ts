import { IsMongoId, IsOptional, Matches } from "class-validator";
import { MONEY_INPUT_MESSAGE, MONEY_INPUT_PATTERN } from "../../../common/format/money-input";

/**
 * Body of `PUT /api/admin/orders/:id/payment/verify`.
 *
 * Both fields are REQUIRED for an order placed under the deposit policy and ignored for a legacy one, which is
 * verified with an empty body exactly as before — so they are optional here and the service enforces them (with a
 * field error each) once it knows which kind of order it has. `amount` is a decimal string, never a number.
 */
export class VerifyPaymentDto {
  @IsOptional()
  @IsMongoId()
  proofId?: string;

  @IsOptional()
  @Matches(MONEY_INPUT_PATTERN, { message: MONEY_INPUT_MESSAGE })
  amount?: string;
}

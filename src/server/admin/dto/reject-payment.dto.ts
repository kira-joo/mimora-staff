import { IsMongoId, IsNotEmpty, IsOptional, IsString, MaxLength } from "class-validator";

export class RejectPaymentDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason!: string;

  /** Payment-policy orders: the receipt to reject. Defaults to the single pending receipt; ignored for a legacy order. */
  @IsOptional()
  @IsMongoId()
  proofId?: string;
}

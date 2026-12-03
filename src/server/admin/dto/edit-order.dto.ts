import { Type } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsDefined, IsInt, IsMongoId, IsObject, IsString, Matches, Max, MaxLength, Min, MinLength, ValidateIf, ValidateNested } from "class-validator";
import { Trim } from "@kira-joo/backend-toolkit-core";
import { CartFulfilmentAddressDto } from "../../shop/dto/cart-fulfilment-address.dto";

class OrderEditLineDto {
  @IsMongoId()
  variantId!: string;

  @IsInt()
  @Min(1)
  @Max(999)
  quantity!: number;
}

export class OrderEditAddressDto extends CartFulfilmentAddressDto {
  @ValidateIf((_, value) => value !== undefined)
  @IsMongoId()
  zoneId?: string;
}

export class OrderEditDraftDto {
  @Matches(/^[a-f0-9]{64}$/)
  revision!: string;

  @ValidateIf((_, value) => value !== undefined)
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => OrderEditLineDto)
  lines?: OrderEditLineDto[];

  @ValidateIf((_, value) => value !== undefined)
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => OrderEditAddressDto)
  address?: OrderEditAddressDto;

  @ValidateIf((_, value) => value !== undefined)
  @IsString()
  @Trim()
  @MaxLength(500)
  notes?: string;
}

export class SaveOrderEditDto extends OrderEditDraftDto {
  @Matches(/^[a-f0-9]{64}$/)
  quoteDigest!: string;
}

export class OrderEditCatalogDto {
  @ValidateIf((_, value) => value !== undefined)
  @IsString()
  @Trim()
  @MinLength(1)
  @MaxLength(100)
  search?: string;

  @ValidateIf((_, value) => value !== undefined)
  @IsMongoId()
  productId?: string;
}

/*
 * Imported first, for the reason `shop/dto/set-cart-fulfilment.dto.ts` documents: the `@Type()` decorators below call
 * `Reflect.getMetadata` when this module is evaluated, and under Turbopack's chunk-splitting the polyfill loaded by
 * `instrumentation.ts`/`route-factories.ts` does not reliably reach this module first. Observed on the dev server: the
 * admin-edit route intermittently failed with "Reflect.getMetadata is not a function" until this import was added.
 */
import "reflect-metadata";
import { Type } from "class-transformer";
import { isMongoId, Validate, ValidatorConstraint, type ValidationArguments, type ValidatorConstraintInterface, ArrayMaxSize, ArrayMinSize, IsArray, IsDefined, IsEmail, IsIn, IsInt, IsMongoId, IsObject, IsString, Matches, Max, MaxLength, Min, MinLength, ValidateIf, ValidateNested } from "class-validator";
import { Trim } from "@kira-joo/backend-toolkit-core";
import { isOrderItemAsset } from "src/server/admin/media/media-targets";
import { MAX_IMAGE_URL, normalizeImageUrl } from "src/server/commerce/custom-item-image";
import { IsStorePhone, NormalizePhone } from "src/server/core/phone/store-phone";

/** A non-negative amount of money as a decimal string with at most two decimal places ("0", "12", "12.5", "12.50"). */
export const MONEY_STRING = /^\d{1,9}(\.\d{1,2})?$/;
const MONEY_MESSAGE = "must be a decimal amount with at most 2 decimal places, 0 or more.";

const present = (_: unknown, value: unknown) => value !== undefined;
const presentAndNotEmpty = (_: unknown, value: unknown) => value !== undefined && value !== "";
const notNullish = (_: unknown, value: unknown) => value !== undefined && value !== null;

const isCustom = (dto: AdminDraftLineDto) => dto.kind === "CUSTOM";

/** A custom line's name: per-language, each at most 200 characters, at least one non-blank (checked by `AdminDraftLineDto.name`). */
export class AdminDraftCustomNameDto {
  @ValidateIf(present)
  @IsString()
  @Trim()
  @MaxLength(200)
  ar?: string;

  @ValidateIf(present)
  @IsString()
  @Trim()
  @MaxLength(200)
  en?: string;
}

@ValidatorConstraint({ name: "customLineName", async: false })
class NameRuleConstraint implements ValidatorConstraintInterface {
  validate(value: unknown) {
    const name = value as { ar?: unknown; en?: unknown } | undefined;
    return [name?.ar, name?.en].some((entry) => typeof entry === "string" && entry.trim().length > 0);
  }
  defaultMessage() {
    return "name needs at least one non-blank language (ar or en).";
  }
}
const NameRule = NameRuleConstraint;

@ValidatorConstraint({ name: "lineVariantId", async: false })
class VariantIdRuleConstraint implements ValidatorConstraintInterface {
  validate(value: unknown, args: ValidationArguments) {
    if ((args.object as AdminDraftLineDto).kind === "CUSTOM") return value === undefined;
    return typeof value === "string" && isMongoId(value);
  }
  defaultMessage(args: ValidationArguments) {
    return (args.object as AdminDraftLineDto).kind === "CUSTOM" ? "a custom item must not carry a variantId" : "variantId must be a mongodb id";
  }
}
const VariantIdRule = VariantIdRuleConstraint;

@ValidatorConstraint({ name: "customItemImageUrl", async: false })
class ImageUrlRuleConstraint implements ValidatorConstraintInterface {
  validate(value: unknown) {
    return typeof value === "string" && normalizeImageUrl(value) !== undefined;
  }
  defaultMessage() {
    return `image.url must be a full https link of at most ${MAX_IMAGE_URL} characters.`;
  }
}
const ImageUrlRule = ImageUrlRuleConstraint;

/** The id must be one the order-item upload hands out, and belong to the very address it comes with — so an edit can never adopt (and later delete) another record's file. */
@ValidatorConstraint({ name: "customItemImagePublicId", async: false })
class ImagePublicIdRuleConstraint implements ValidatorConstraintInterface {
  validate(value: unknown, args: ValidationArguments) {
    const { url } = args.object as AdminDraftLineImageDto;
    return typeof value === "string" && isOrderItemAsset(value) && typeof url === "string" && url.includes(value);
  }
  defaultMessage() {
    return "image.publicId must be the id of the image uploaded for this item.";
  }
}
const ImagePublicIdRule = ImagePublicIdRuleConstraint;

/** A custom item's picture: a direct link (`url` alone), or an upload (`url` and `publicId`). Never fetched here. */
export class AdminDraftLineImageDto {
  @Validate(ImageUrlRule)
  url!: string;

  @ValidateIf(present)
  @Validate(ImagePublicIdRule)
  publicId?: string;
}

/**
 * One draft line, discriminated by `kind`: absent or "CATALOG" is a catalog line (`variantId` required), "CUSTOM" is a
 * staff-added item (`name` and `unitPrice` required, no `variantId`).
 */
export class AdminDraftLineDto {
  @ValidateIf(present)
  @IsIn(["CATALOG", "CUSTOM"])
  kind?: "CATALOG" | "CUSTOM";

  /** The existing order line's id; omitted for a line the edit adds. */
  @ValidateIf(present)
  @IsMongoId()
  lineId?: string;

  /** Required (a Mongo id) on a catalog line; a custom item has no catalog variant, so sending one is an error rather than silently ignored. */
  @Validate(VariantIdRule)
  variantId?: string;

  @ValidateIf(isCustom)
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => AdminDraftCustomNameDto)
  @Validate(NameRule)
  name?: AdminDraftCustomNameDto;

  @IsInt()
  @Min(1)
  @Max(999)
  quantity!: number;

  /** Catalog: optional manual price. Custom: required. */
  @ValidateIf((dto: AdminDraftLineDto) => isCustom(dto) || dto.unitPrice !== undefined)
  @IsDefined()
  @Matches(MONEY_STRING, { message: `unitPrice ${MONEY_MESSAGE}` })
  unitPrice?: string;

  @ValidateIf((dto: AdminDraftLineDto) => isCustom(dto) && dto.description !== undefined)
  @IsString()
  @Trim()
  @MaxLength(500)
  description?: string;

  @ValidateIf(present)
  @IsString()
  @Trim()
  @MaxLength(500)
  note?: string;

  /** Custom items only. Omitted keeps the line's picture, `null` removes it. */
  @ValidateIf((dto: AdminDraftLineDto) => isCustom(dto) && dto.image !== undefined && dto.image !== null)
  @IsObject()
  @ValidateNested()
  @Type(() => AdminDraftLineImageDto)
  image?: AdminDraftLineImageDto | null;
}

export class AdminDraftAddressDto {
  @IsString()
  @Trim()
  @MinLength(1)
  @MaxLength(120)
  recipientName!: string;

  @IsString()
  @Trim()
  @NormalizePhone()
  @IsStorePhone()
  @MaxLength(32)
  phone!: string;

  @IsString()
  @Trim()
  @MinLength(1)
  @MaxLength(200)
  addressLine1!: string;

  @ValidateIf(present)
  @IsString()
  @Trim()
  @MaxLength(200)
  addressLine2?: string;

  @IsString()
  @Trim()
  @MinLength(1)
  @MaxLength(100)
  city!: string;

  @IsString()
  @Trim()
  @MinLength(1)
  @MaxLength(100)
  governorate!: string;

  @ValidateIf(present)
  @IsString()
  @Trim()
  @MaxLength(20)
  postalCode?: string;
}

/** Contact edits: an omitted field is left as it is, an empty string clears it. */
export class AdminDraftContactDto {
  @ValidateIf(present)
  @IsString()
  @Trim()
  @MaxLength(100)
  name?: string;

  @ValidateIf(presentAndNotEmpty)
  @IsString()
  @Trim()
  @NormalizePhone()
  @IsStorePhone()
  @MaxLength(32)
  phone?: string;

  @ValidateIf(presentAndNotEmpty)
  @IsString()
  @Trim()
  @MaxLength(254)
  @IsEmail()
  email?: string;
}

export class AdminDraftFulfilmentDto {
  @IsIn(["DELIVERY", "PICKUP"])
  mode!: "DELIVERY" | "PICKUP";

  @ValidateIf(notNullish)
  @IsObject()
  @ValidateNested()
  @Type(() => AdminDraftAddressDto)
  address?: AdminDraftAddressDto;

  @ValidateIf(present)
  @IsMongoId()
  zoneId?: string;

  /** A delivery that is not one of the store's zones, by the name staff typed ("Uber", an unlisted governorate). Sent instead of `zoneId`, and always with its own `shippingFeeOverride`. */
  @ValidateIf(present)
  @IsString()
  @Trim()
  @MinLength(1)
  @MaxLength(100)
  customZone?: string;

  @ValidateIf(present)
  @IsMongoId()
  pickupLocationId?: string;

  /** `null` or omitted: the fee comes from the shipping engine. "0.00" is a valid override (free delivery). Required with `customZone`, which has no fee of its own. */
  @ValidateIf((dto: AdminDraftFulfilmentDto) => dto.customZone !== undefined || notNullish(dto, dto.shippingFeeOverride))
  @Matches(MONEY_STRING, { message: `shippingFeeOverride ${MONEY_MESSAGE}` })
  shippingFeeOverride?: string | null;

  @ValidateIf(present)
  @IsString()
  @Trim()
  @MaxLength(500)
  deliveryInstructions?: string;
}

export class AdminDraftGiftWrapDto {
  @IsInt()
  @Min(0)
  @Max(999)
  quantity!: number;

  @ValidateIf(notNullish)
  @Matches(MONEY_STRING, { message: `unitFeeOverride ${MONEY_MESSAGE}` })
  unitFeeOverride?: string;
}

export class AdminDraftDiscountDto {
  @IsIn(["KEEP", "NONE", "PROMOTION", "MANUAL"])
  kind!: "KEEP" | "NONE" | "PROMOTION" | "MANUAL";

  @ValidateIf((dto: AdminDraftDiscountDto) => dto.kind === "PROMOTION")
  @IsString()
  @Trim()
  @MinLength(1)
  @MaxLength(64)
  code?: string;

  @ValidateIf((dto: AdminDraftDiscountDto) => dto.kind === "MANUAL")
  @IsDefined()
  @Matches(MONEY_STRING, { message: `amount ${MONEY_MESSAGE}` })
  amount?: string;

  @ValidateIf((dto: AdminDraftDiscountDto) => dto.kind === "MANUAL" && dto.reason !== undefined)
  @IsString()
  @Trim()
  @MaxLength(200)
  reason?: string;
}

/**
 * The complete order as staff want it. Lines are a full replacement set (a line not listed is removed). For every
 * optional text field — contact, notes, gift message, delivery instructions, a line note — an omitted value keeps what
 * the order has and an empty string clears it.
 */
export class AdminOrderDraftDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => AdminDraftLineDto)
  lines!: AdminDraftLineDto[];

  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => AdminDraftContactDto)
  contact!: AdminDraftContactDto;

  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => AdminDraftFulfilmentDto)
  fulfilment!: AdminDraftFulfilmentDto;

  /** `null` or quantity 0 = no gift wrap. Omitted keeps the order's gift wrap as it is. */
  @ValidateIf(notNullish)
  @IsObject()
  @ValidateNested()
  @Type(() => AdminDraftGiftWrapDto)
  giftWrap?: AdminDraftGiftWrapDto | null;

  /** Omitted is `{ kind: "KEEP" }`. */
  @ValidateIf(present)
  @IsObject()
  @ValidateNested()
  @Type(() => AdminDraftDiscountDto)
  discount?: AdminDraftDiscountDto;

  @ValidateIf(present)
  @IsString()
  @Trim()
  @MaxLength(1000)
  giftMessage?: string;

  @ValidateIf(present)
  @IsString()
  @Trim()
  @MaxLength(500)
  notes?: string;
}

export class AdminEditPreviewDto {
  @Matches(/^[a-f0-9]{64}$/)
  revision!: string;

  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => AdminOrderDraftDto)
  draft!: AdminOrderDraftDto;
}

export class AdminEditSaveDto extends AdminEditPreviewDto {
  @Matches(/^[a-f0-9]{64}$/)
  quoteDigest!: string;

  /** Why staff made the change — recorded on the timeline and in the audit trail, never shown to the customer. */
  @ValidateIf(present)
  @IsString()
  @Trim()
  @MaxLength(500)
  reason?: string;
}

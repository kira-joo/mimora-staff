import type { ImageAsset } from "@kira-joo/toolkit-common";
import type { ProductSchema } from "../catalog/product.schema";
import { inventorySettingsRepository, variantRepository } from "../core/repositories";
import { buildVariantMatrix } from "../engines/variant-matrix/build-variant-matrix";
import type { MatrixVariant } from "../engines/variant-matrix/variant-matrix.types";
import { resolveLowStock } from "../engines/variant-matrix/resolve-low-stock";
import { resolvePurchasability } from "../engines/purchasability/resolve-purchasability";

/** The `InventorySettings.lowStockThreshold` schema default, used only before a store has any settings document. */
const DEFAULT_LOW_STOCK_THRESHOLD = 5;

/**
 * The storefront's per-variant projection: the engine's compact matrix plus the
 * display facts the product page needs to be truthful — never admin inventory
 * detail. `stock` itself is NOT here: `onBackorder` says only that a
 * CONTINUE_SELLING variant has nothing on hand (so the page says "available to
 * order", not "in stock"), and the quantity stays private.
 */
export interface StorefrontMatrixVariant extends MatrixVariant {
  sku: string;
  backorderPolicy: "DENY" | "CONTINUE_SELLING";
  /** Purchasable only because the merchant sells past zero: CONTINUE_SELLING with no stock on hand. */
  onBackorder: boolean;
  unitOfMeasure: string;
  unitsPerSale: number;
  /** Colour-specific imagery; empty means the product's own gallery applies. */
  galleryOverride: ImageAsset[];
}

/**
 * The variant rows of one published product, exactly as the product page and its live stock check show them. The ONE
 * construction: `getProductDetail` and the availability endpoint both call it, so the two can never disagree about
 * whether a variant is purchasable, low on stock or on backorder.
 *
 * Needs only the product's `_id` and `lifecycle` (purchasability depends on the lifecycle), so a caller that does not
 * render the product can read just those two fields.
 */
export async function readStorefrontVariants(product: Pick<ProductSchema, "_id" | "lifecycle">): Promise<StorefrontMatrixVariant[]> {
  const variants = await variantRepository.findAll({ where: { productId: product._id } });

  const inventorySettings = await inventorySettingsRepository.findOne({ where: {}, skipThrowError: true });
  const defaultThreshold = inventorySettings?.lowStockThreshold ?? DEFAULT_LOW_STOCK_THRESHOLD;

  const matrixVariants: StorefrontMatrixVariant[] = variants.map((variant) => {
    const purchasability = resolvePurchasability({
      productLifecycle: product.lifecycle,
      discontinued: variant.discontinued,
      stock: variant.stock,
      backorderPolicy: variant.backorderPolicy,
    });

    return {
      variantId: variant._id.toString(),
      optionValues: variant.optionValues,
      price: variant.price,
      compareAtPrice: variant.compareAtPrice,
      sku: variant.sku,
      backorderPolicy: variant.backorderPolicy ?? "DENY",
      onBackorder: variant.backorderPolicy === "CONTINUE_SELLING" && purchasability.purchasable && variant.stock <= 0,
      unitOfMeasure: variant.unitOfMeasure ?? "EACH",
      unitsPerSale: variant.unitsPerSale ?? 1,
      galleryOverride: variant.galleryOverride ?? [],
      purchasable: purchasability.purchasable,
      lowStock: resolveLowStock({
        purchasable: purchasability.purchasable,
        backorderPolicy: variant.backorderPolicy,
        stock: variant.stock,
        variantThreshold: variant.lowStockThreshold,
        defaultThreshold,
      }),
    };
  });

  // `buildVariantMatrix` asserts the axis cap and returns the same array it was given, so the extra fields survive.
  return buildVariantMatrix(matrixVariants) as StorefrontMatrixVariant[];
}

import type mongoose from "mongoose";
import { ProductModel } from "../../catalog/product.schema";
import { VariantModel } from "../../catalog/variant.schema";

/** What an order line (keyed by line number in the result) points at today: the product's id (only while it still exists) and its primary image. */
export interface LineProduct {
  productId: string;
  imageUrl?: string;
}

interface LineRef {
  lineNumber: number;
  /** Absent on a custom line, which has no product to resolve. */
  variantId?: mongoose.Types.ObjectId;
  productId?: mongoose.Types.ObjectId;
}

/**
 * Read-only enrichment of an order's lines with the product they were bought from, for the staff items table
 * (thumbnail + link). The order snapshot is never touched and never re-derived: a deleted product simply has no
 * entry, so the line keeps its snapshotted name with no link and no image.
 *
 * Always one product query for all lines (`$in`, projecting only the image fields). Lines placed before
 * `productId` was snapshotted fall back to their variant's product through one more batched `$in`, and only when
 * such a line exists.
 */
export async function resolveLineProducts(lines: LineRef[]): Promise<Map<number, LineProduct>> {
  const productIdByVariant = new Map<string, string>();
  const legacyVariantIds = lines.flatMap((line) => (!line.productId && line.variantId ? [line.variantId] : []));
  if (legacyVariantIds.length > 0) {
    const variants = await VariantModel.find({ _id: { $in: legacyVariantIds } }, { productId: 1 }).lean();
    for (const variant of variants) if (variant.productId) productIdByVariant.set(variant._id.toString(), variant.productId.toString());
  }

  const productIdOf = (line: LineRef) => line.productId?.toString() ?? (line.variantId ? productIdByVariant.get(line.variantId.toString()) : undefined);
  const productIds = [...new Set(lines.map(productIdOf).filter((id): id is string => id !== undefined))];
  if (productIds.length === 0) return new Map<number, LineProduct>();

  // `images` sliced to the first entry: the primary image, without pulling a whole gallery per product.
  const products = await ProductModel.find({ _id: { $in: productIds } }, { images: { $slice: 1 }, "listing.primaryImage": 1 }).lean();
  const byProduct = new Map<string, LineProduct>(
    products.map((product) => [product._id.toString(), { productId: product._id.toString(), imageUrl: (product.images?.[0] ?? product.listing?.primaryImage)?.secureUrl }])
  );

  const result = new Map<number, LineProduct>();
  for (const line of lines) {
    const id = productIdOf(line);
    const found = id ? byProduct.get(id) : undefined;
    if (found) result.set(line.lineNumber, found);
  }
  return result;
}

/**
 * Thumbnails (by line number) for the lines that carry no `imageUrl` snapshot of their own — orders placed before it
 * existed — read from the catalog as it is today: a display fallback only, the snapshot always wins. One batched
 * `resolveLineProducts` for all such lines, and no query at all when every line has its own snapshot. A deleted product
 * yields no entry, and that line shows a placeholder.
 */
export async function resolveMissingLineImages(lines: ReadonlyArray<LineRef & { imageUrl?: string }>): Promise<Map<number, string>> {
  // A custom line has no product image to look up (its ref carries neither a variant nor a product).
  const missing = lines.filter((line) => !line.imageUrl && (line.variantId || line.productId));
  const images = new Map<number, string>();
  if (missing.length === 0) return images;
  const products = await resolveLineProducts(missing.map(({ lineNumber, variantId, productId }) => ({ lineNumber, variantId, productId })));
  for (const [lineNumber, product] of products) if (product.imageUrl) images.set(lineNumber, product.imageUrl);
  return images;
}

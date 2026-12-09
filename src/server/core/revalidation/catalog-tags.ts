import { createHash } from "node:crypto";
import { ProductModel } from "../../catalog/product.schema";
import { CacheTag } from "./cache-tag";

/**
 * Precise catalog cache tags. The storefront implements the identical contract and tags its cached reads with these:
 *
 * - `PRODUCTS`        — product LISTS and FACETS (listing, category, collection and brand pages, home rails, the slug list).
 * - `PRODUCT_DETAILS` — every product page's data (detail, reviews, related rail). Catalog-wide.
 * - `PRODUCT:<x>`     — ONE product page, see {@link productTag}.
 *
 * Publishing `PRODUCTS` plus one `PRODUCT:<slug>` is what a single product's edit needs; the catalog-wide pair
 * ({@link CATALOG_WIDE_TAGS}) is for changes whose reach cannot be named by a slug (box contents, groups, related rails,
 * lifecycle, imports, settings read on every card).
 */
export const PRODUCTS = CacheTag.PRODUCTS;
export const PRODUCT_DETAILS = CacheTag.PRODUCT_DETAILS;
export const CATALOG_WIDE_TAGS: readonly string[] = [PRODUCTS, PRODUCT_DETAILS];

const PLAIN_SLUG = /^[a-z0-9][a-z0-9-]{0,199}$/;

/**
 * The per-product tag. A plain ASCII slug is used as is; anything else (Arabic, spaces, upper case, over-long) is
 * hashed so the tag stays a short, safe token: `PRODUCT:#` + the first 32 hex characters of the slug's UTF-8 SHA-256.
 * The storefront computes the same value — the test vectors in `catalog-tags.test.ts` pin the contract.
 */
export function productTag(slug: string): string {
  if (PLAIN_SLUG.test(slug)) return `PRODUCT:${slug}`;
  return `PRODUCT:#${createHash("sha256").update(slug, "utf8").digest("hex").slice(0, 32)}`;
}

/** What one product's content change publishes: the lists it appears in, and its own page. */
export function productContentTags(slugs: readonly string[]): string[] {
  return [...new Set([PRODUCTS, ...slugs.map(productTag)])];
}

/**
 * The same, for a route that knows product ids rather than slugs. One lean projected read.
 *
 * A `revalidateTags` resolver is awaited OUTSIDE `runRevalidation`'s try/catch, so a throw here would turn an
 * already-committed write into a 500. This never throws: a failed lookup degrades to the catalog-wide tags — a wider
 * invalidation than needed, never a missing one.
 */
export async function tagsForProductIds(productIds: ReadonlyArray<unknown>): Promise<string[]> {
  try {
    const ids = [...new Set(productIds.map(String))];
    const products = await ProductModel.find({ _id: { $in: ids } }, { slug: 1 }).lean();
    return productContentTags(products.map((product) => product.slug));
  } catch (error) {
    console.warn("[revalidation] could not resolve product slugs for cache tags; publishing catalog-wide tags instead:", error);
    return [...CATALOG_WIDE_TAGS];
  }
}

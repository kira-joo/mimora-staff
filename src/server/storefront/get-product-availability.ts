import { NotFoundError } from "@kira-joo/backend-toolkit-core";
import { productRepository } from "../core/repositories";
import { readStorefrontVariants, type StorefrontMatrixVariant } from "./storefront-variants";

export interface ProductAvailabilityView {
  variants: StorefrontMatrixVariant[];
}

/**
 * The live stock check for a product page: the same `variants` rows `getProductDetail` returns, without the product
 * document, the linked products or the included products. The storefront fetches this uncached, so the page's stock
 * signal stays current while the product page itself is served from the cache.
 *
 * An unknown, draft or archived slug is a 404, exactly as in `getProductDetail`.
 */
export async function getProductAvailability(slug: string): Promise<ProductAvailabilityView> {
  const product = await productRepository.findOne({
    where: { slug, lifecycle: "published" },
    select: { _id: true, lifecycle: true },
    skipThrowError: true,
  });
  if (!product) throw new NotFoundError(`Product "${slug}" was not found.`);

  return { variants: await readStorefrontVariants(product) };
}

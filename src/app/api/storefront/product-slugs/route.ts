import { createGetRoute } from "src/server/core/route-factories";
import { listProductSlugs } from "src/server/storefront/list-product-slugs";

export const dynamic = "force-dynamic";

/**
 * Every published product's slug and last-update time, in one lean query — what the storefront's sitemap and static
 * params need, instead of paging full product documents. (Not under `products/`: that would collide with `[slug]`.)
 */
export const GET = createGetRoute({
  auth: false,
  handler: async () => listProductSlugs(),
});

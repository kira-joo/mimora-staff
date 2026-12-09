import { SlugParamsDto } from "src/server/catalog/dto/slug-params.dto";
import { getProductAvailability } from "src/server/storefront/get-product-availability";
import { createGetRoute } from "src/server/core/route-factories";

export const dynamic = "force-dynamic";

/**
 * The product page's live stock check: `{ variants }`, identical to the detail's `variants`, without the linked and
 * included product queries. Public and uncached on purpose — the storefront does not cache it.
 */
export const GET = createGetRoute({
  params: SlugParamsDto,
  auth: false,
  handler: async ({ params }) => getProductAvailability(params.slug),
});

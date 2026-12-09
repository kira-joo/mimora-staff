import { createPutRoute } from "../../../../../../server/core/route-factories";
import { MongoIdParamsDto } from "../../../../../../server/catalog/dto/mongo-id-params.dto";
import { UpdateProductLifecycleDto } from "../../../../../../server/admin/dto/update-product-lifecycle.dto";
import { setProductLifecycle } from "../../../../../../server/admin/products/set-product-lifecycle";
import { AppPermission } from "../../../../../../common/authorization/authorization-registry";
import { CATALOG_WIDE_TAGS } from "../../../../../../server/core/revalidation/catalog-tags";

export const PUT = createPutRoute({
  auth: { permissions: [AppPermission.PRODUCT.UPDATE] },
  params: MongoIdParamsDto,
  body: UpdateProductLifecycleDto,
  // Publishing or unpublishing changes box contents, groups and related rails on other products' pages.
  revalidateTags: [...CATALOG_WIDE_TAGS],
  handler: async ({ params, body }) => setProductLifecycle(params.id, body.lifecycle),
});

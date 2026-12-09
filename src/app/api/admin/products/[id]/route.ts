import { createGetRoute, createPutRoute, createDeleteRoute } from "../../../../../server/core/route-factories";
import { MongoIdParamsDto } from "../../../../../server/catalog/dto/mongo-id-params.dto";
import { UpdateProductDto } from "../../../../../server/admin/dto/update-product.dto";
import { updateProduct } from "../../../../../server/admin/products/update-product";
import { productRepository } from "../../../../../server/core/repositories";
import { AppPermission } from "../../../../../common/authorization/authorization-registry";
import { assertAttributeIdentity } from "../../../../../server/catalog/attribute-catalog-store";
import { CATALOG_WIDE_TAGS, productContentTags } from "../../../../../server/core/revalidation/catalog-tags";

export const GET = createGetRoute({
  auth: { permissions: [AppPermission.PRODUCT.READ_ONE] },
  params: MongoIdParamsDto,
  handler: async ({ params }) => {
    const product = await productRepository.findOne({ where: { _id: params.id } });
    return product;
  },
});

export const PUT = createPutRoute({
  auth: { permissions: [AppPermission.PRODUCT.UPDATE] },
  params: MongoIdParamsDto,
  body: UpdateProductDto,
  handler: async ({ params, body }) => {
    // Keys already on this product always pass (passed explicitly, not left to the catalog), so saving a legacy
    // product unchanged is never refused. A missing product falls through to updateProduct's own 404.
    if (body.attributes) {
      const current = await productRepository.findOne({ where: { _id: params.id }, skipThrowError: true });
      await assertAttributeIdentity(body.attributes, (current?.attributes ?? []).map((attribute) => attribute.key));
    }
    const product = await updateProduct(params.id, {
      name: body.name,
      description: body.description,
      slug: body.slug,
      categoryId: body.categoryId,
      collectionIds: body.collectionIds,
      brandId: body.brandId,
      sizeGuide: body.sizeGuide,
      images: body.images,
      optionAxes: body.optionAxes,
      attributes: body.attributes,
      seoTitle: body.seoTitle,
      seoDescription: body.seoDescription,
      publishAt: body.publishAt ? new Date(body.publishAt) : undefined,
    });

    return product;
  },
  // A renamed product's OLD url is not published here (the old slug is gone by now); that page ages out within the
  // storefront's 120 s live TTL.
  // Declared after the handler so `result` is inferred from its return type.
  revalidateTags: ({ result }) => productContentTags([result.slug]),
});

export const DELETE = createDeleteRoute({
  auth: { permissions: [AppPermission.PRODUCT.DELETE] },
  params: MongoIdParamsDto,
  // An archived product leaves boxes, groups and related rails too, so this is not one page's worth of tags.
  revalidateTags: [...CATALOG_WIDE_TAGS],
  handler: async ({ params }) => {
    await productRepository.update({ where: { _id: params.id } }, { lifecycle: "archived" });
    return;
  },
});

import { AppPermission, CustomPermission } from "src/common/authorization/authorization-registry";
import { OrderEditCatalogDto } from "src/server/admin/dto/edit-order.dto";
import { listProducts } from "src/server/admin/products/list-products";
import { productRepository, variantRepository } from "src/server/core/repositories";
import { createGetRoute } from "src/server/core/route-factories";

export const GET = createGetRoute({
  auth: { permissions: [CustomPermission.ORDER_EDIT, AppPermission.ORDER.READ_ONE], permissionMode: "all" },
  query: OrderEditCatalogDto,
  handler: async ({ query }) => {
    if (!query.productId) {
      const { data, ...page } = await listProducts({ lifecycle: "published", search: query.search, limit: 20, page: 1 });
      return { ...page, data: data.map(({ _id, name }) => ({ _id, name })), variants: [] };
    }
    const product = await productRepository.findOne({ where: { _id: query.productId, lifecycle: "published" } });
    const variants = await variantRepository.findAll({ where: { productId: product._id, discontinued: { $ne: true } } });
    // The same primary image placement snapshots onto a new order line, so the editor shows it before saving.
    const imageUrl = (product.images?.[0] ?? product.listing?.primaryImage)?.secureUrl;
    return { data: [], variants: variants.map((variant) => ({
      id: String(variant._id), sku: variant.sku, price: variant.price.toFixed(2), stock: variant.stock, ...(imageUrl ? { imageUrl } : {}),
      options: variant.optionValues.map((option) => {
        const label = product.optionAxes?.find((axis) => axis.key === option.key)?.values?.find((value) => value.key === option.value)?.label;
        return label ?? { ar: option.value, en: option.value };
      }),
    })) };
  },
});

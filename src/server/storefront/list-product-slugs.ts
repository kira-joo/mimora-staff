import { ProductModel } from "../catalog/product.schema";

export interface ProductSlugEntry {
  slug: string;
  /** ISO-8601, for the sitemap's `lastmod`. */
  updatedAt: string;
}

/** Published products only (a draft or archived product has no page), sorted by `_id` so the order is stable. */
export async function listProductSlugs(): Promise<{ data: ProductSlugEntry[] }> {
  // `updatedAt` comes from the schema's `timestamps: true`; the schema class does not declare it, hence the narrowing.
  const products = await ProductModel.find({ lifecycle: "published" }, { slug: 1, updatedAt: 1 }).sort({ _id: 1 }).lean<Array<{ slug: string; updatedAt: Date }>>();
  return { data: products.map((product) => ({ slug: product.slug, updatedAt: product.updatedAt.toISOString() })) };
}

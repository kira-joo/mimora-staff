import mongoose from "mongoose";
import { NextRequest } from "next/server";
import { toMoney } from "@kira-joo/toolkit-common";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { connectToDatabase } from "src/server/core/db/connect";
import { CategoryModel } from "src/server/catalog/category.schema";
import { ProductModel } from "src/server/catalog/product.schema";
import { VariantModel } from "src/server/catalog/variant.schema";
import { InventorySettingsModel } from "src/server/fulfilment/inventory-settings.schema";

/**
 * The two endpoints the storefront's performance work leans on: the product page's live stock check (the detail's
 * `variants` without the detail's other queries) and the slug list behind the sitemap and static params.
 */
process.env.MONGODB_URI ??= "mongodb://localhost:27020/store-platform-staff-test?replicaSet=rs0&directConnection=true";
process.env.MONGODB_DB ??= "store-platform-staff-test";
process.env.STAFF_JWT_SECRET ??= "test-staff-secret-at-least-32-characters-long";

type Handler = (request: NextRequest, context: { params: Promise<Record<string, string>> }) => Promise<Response>;
const detailRoute = (await import("./products/[slug]/route")).GET as unknown as Handler;
const availabilityRoute = (await import("./products/[slug]/availability/route")).GET as unknown as Handler;
const slugsRoute = (await import("./product-slugs/route")).GET as unknown as Handler;

const call = (handler: Handler, path: string, params: Record<string, string> = {}) => handler(new NextRequest(`http://localhost${path}`), { params: Promise.resolve(params) });

const clean = () => Promise.all([CategoryModel.deleteMany({}), ProductModel.deleteMany({}), VariantModel.deleteMany({}), InventorySettingsModel.deleteMany({})]);

beforeAll(async () => {
  await connectToDatabase();
});
afterEach(clean);
afterAll(async () => {
  await clean();
  await mongoose.disconnect();
});

async function seedProduct(slug: string, lifecycle: "published" | "draft" | "archived" = "published") {
  const category = (await CategoryModel.findOne({})) ?? (await CategoryModel.create({ slug: "tops", name: { en: "Tops", ar: "ملابس" }, published: true }));
  return ProductModel.create({
    slug,
    categoryId: category._id,
    lifecycle,
    name: { en: slug, ar: "بيجامة" },
    optionAxes: [{ key: "size", name: { en: "Size", ar: "المقاس" } }],
  });
}

describe("GET /api/storefront/products/[slug]/availability", () => {
  it("returns exactly the variants the product detail returns", async () => {
    await InventorySettingsModel.create({ lowStockThreshold: 3 });
    const product = await seedProduct("pajamas");
    await VariantModel.create([
      { productId: product._id, sku: "P-S", variantKey: "p|size=s", optionValues: [{ key: "size", value: "s" }], price: toMoney("50.00"), compareAtPrice: toMoney("70.00"), stock: 2 },
      { productId: product._id, sku: "P-M", variantKey: "p|size=m", optionValues: [{ key: "size", value: "m" }], price: toMoney("55.00"), stock: 0 },
      { productId: product._id, sku: "P-L", variantKey: "p|size=l", optionValues: [{ key: "size", value: "l" }], price: toMoney("55.00"), stock: 0, backorderPolicy: "CONTINUE_SELLING" },
      { productId: product._id, sku: "P-XL", variantKey: "p|size=xl", optionValues: [{ key: "size", value: "xl" }], price: toMoney("55.00"), stock: 9, discontinued: true },
    ]);

    const detail = await call(detailRoute, "/api/storefront/products/pajamas", { slug: "pajamas" });
    const availability = await call(availabilityRoute, "/api/storefront/products/pajamas/availability", { slug: "pajamas" });

    expect(detail.status).toBe(200);
    expect(availability.status).toBe(200);
    const detailBody = (await detail.json()) as { variants: unknown[] };
    const availabilityBody = (await availability.json()) as { variants: Array<Record<string, unknown>> };
    expect(Object.keys(availabilityBody)).toEqual(["variants"]);
    expect(availabilityBody.variants).toHaveLength(4);
    expect(availabilityBody.variants).toEqual(detailBody.variants);
    // The facts the live check exists for are really in the rows.
    const bySku = Object.fromEntries(availabilityBody.variants.map((row) => [row.sku as string, row]));
    expect(bySku["P-S"]).toMatchObject({ purchasable: true, lowStock: true });
    expect(bySku["P-M"]).toMatchObject({ purchasable: false });
    expect(bySku["P-L"]).toMatchObject({ purchasable: true, onBackorder: true });
    expect(bySku["P-XL"]).toMatchObject({ purchasable: false });
    for (const row of availabilityBody.variants) expect(row).not.toHaveProperty("stock");
  });

  it("is a 404 for an unknown slug and for a draft or archived product", async () => {
    await seedProduct("hidden-draft", "draft");
    await seedProduct("hidden-archived", "archived");

    for (const slug of ["no-such-product", "hidden-draft", "hidden-archived"]) {
      const response = await call(availabilityRoute, `/api/storefront/products/${slug}/availability`, { slug });
      expect(response.status, slug).toBe(404);
    }
  });
});

describe("GET /api/storefront/product-slugs", () => {
  it("lists only published products, as { slug, updatedAt }, sorted by _id", async () => {
    const first = await seedProduct("first");
    await seedProduct("a-draft", "draft");
    await seedProduct("an-archived", "archived");
    const second = await seedProduct("بيجامة-شتوي");

    const response = await call(slugsRoute, "/api/storefront/product-slugs");
    const body = (await response.json()) as { data: Array<{ slug: string; updatedAt: string }> };

    expect(response.status).toBe(200);
    expect(Object.keys(body)).toEqual(["data"]);
    expect(body.data.map((entry) => entry.slug)).toEqual(["first", "بيجامة-شتوي"]);
    for (const entry of body.data) {
      expect(Object.keys(entry).sort()).toEqual(["slug", "updatedAt"]);
      expect(new Date(entry.updatedAt).toISOString()).toBe(entry.updatedAt);
    }
    expect(body.data[0]!.updatedAt).toBe((first as unknown as { updatedAt: Date }).updatedAt.toISOString());
    expect(body.data[1]!.updatedAt).toBe((second as unknown as { updatedAt: Date }).updatedAt.toISOString());
  });

  it("is an empty list when nothing is published", async () => {
    await seedProduct("only-draft", "draft");
    const response = await call(slugsRoute, "/api/storefront/product-slugs");
    expect(await response.json()).toEqual({ data: [] });
  });
});

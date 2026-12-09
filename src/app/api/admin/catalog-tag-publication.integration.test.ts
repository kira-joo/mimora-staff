import mongoose from "mongoose";
import { toMoney } from "@kira-joo/toolkit-common";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { connectToDatabase } from "src/server/core/db/connect";
import { CategoryModel } from "src/server/catalog/category.schema";
import { ProductModel } from "src/server/catalog/product.schema";
import { VariantModel } from "src/server/catalog/variant.schema";
import { removeHarnessStaff, signInAsOwner, type AdminCaller, type RouteHandler } from "./test-support/admin-route-harness";

/**
 * Which cache tags a catalog mutation publishes. One product's edit publishes the lists plus THAT product's page
 * (`PRODUCTS`, `PRODUCT:<slug>`); what cannot be named by a slug publishes the catalog-wide pair; and a resolver whose
 * slug lookup fails degrades to the catalog-wide pair instead of turning a committed write into a 500.
 */
vi.mock("next/headers", async () => {
  const { harnessCookieJar } = await import("./test-support/admin-route-harness");
  return { cookies: async () => ({ set: () => undefined, get: (name: string) => (harnessCookieJar.has(name) ? { name, value: harnessCookieJar.get(name)! } : undefined) }) };
});

process.env.MONGODB_URI ??= "mongodb://localhost:27020/store-platform-staff-test?replicaSet=rs0&directConnection=true";
process.env.MONGODB_DB ??= "store-platform-staff-test";
process.env.STAFF_JWT_SECRET ??= "test-staff-secret-at-least-32-characters-long";

const productCreate = (await import("./products/route")).POST as RouteHandler;
const productUpdate = (await import("./products/[id]/route")).PUT as RouteHandler;
const productDelete = (await import("./products/[id]/route")).DELETE as RouteHandler;
const lifecycle = (await import("./products/[id]/lifecycle/route")).PUT as RouteHandler;
const variantCreate = (await import("./variants/route")).POST as RouteHandler;
const variantUpdate = (await import("./variants/[id]/route")).PUT as RouteHandler;
const variantDelete = (await import("./variants/[id]/route")).DELETE as RouteHandler;
const bulkUpdate = (await import("./variants/bulk/route")).PUT as RouteHandler;

const L = (en: string, ar = en) => ({ en, ar });
const realFetch = globalThis.fetch;
const revalidations: string[][] = [];
let owner: AdminCaller;
let categoryId: string;

const clean = () => Promise.all([ProductModel.deleteMany({}), VariantModel.deleteMany({}), CategoryModel.deleteMany({})]);

async function seedProduct(slug: string) {
  const product = await ProductModel.create({ slug, categoryId, lifecycle: "published", name: L(slug, "بيجامة"), optionAxes: [{ key: "size", name: L("Size", "المقاس") }] });
  const variant = await VariantModel.create({ productId: product._id, sku: `${slug}-S`, variantKey: `${slug}|size=s`, optionValues: [{ key: "size", value: "s" }], price: toMoney("50.00"), stock: 4 });
  return { product: product._id.toString(), variant: variant._id.toString() };
}

beforeAll(async () => {
  await connectToDatabase();
  owner = await signInAsOwner();
});
afterAll(async () => {
  await Promise.all([removeHarnessStaff(), clean()]);
  await mongoose.disconnect();
});
beforeEach(async () => {
  await clean();
  categoryId = (await CategoryModel.create({ slug: "tops", name: L("Tops", "ملابس"), published: true }))._id.toString();
  revalidations.length = 0;
  process.env.STOREFRONT_REVALIDATE_URL = "http://storefront.test/api/revalidate";
  process.env.REVALIDATE_SECRET = "test-revalidate-secret";
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).startsWith("http://storefront.test/")) {
      revalidations.push((JSON.parse(String(init?.body)) as { tags: string[] }).tags);
      return new Response(null, { status: 200 });
    }
    return realFetch(url, init);
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("one product's content publishes the lists and that product's page", () => {
  it("variant PUT publishes exactly PRODUCTS and the owning product's tag", async () => {
    const { variant } = await seedProduct("pajamas");
    await seedProduct("other-product");

    const response = await owner.call(variantUpdate, `/api/admin/variants/${variant}`, { method: "PUT", params: { id: variant }, body: { price: "60.00" } });

    expect(response.status).toBe(200);
    await vi.waitFor(() => expect(revalidations).toHaveLength(1));
    expect(revalidations).toEqual([["PRODUCTS", "PRODUCT:pajamas"]]);
  });

  it("a non-ASCII slug is published as its hashed tag", async () => {
    const { variant } = await seedProduct("بيجامة-شتوي");

    await owner.call(variantUpdate, `/api/admin/variants/${variant}`, { method: "PUT", params: { id: variant }, body: { price: "61.00" } });

    await vi.waitFor(() => expect(revalidations).toHaveLength(1));
    expect(revalidations).toEqual([["PRODUCTS", "PRODUCT:#cb2e82db179a18b609ca57b7dfb38db9"]]);
  });

  it("variant POST and bulk PUT publish the same pair", async () => {
    const { product, variant } = await seedProduct("pajamas");

    const created = await owner.call(variantCreate, "/api/admin/variants", { method: "POST", body: { productId: product, sku: "pajamas-M", optionValues: [{ key: "size", value: "m" }], price: "55.00", stock: 3 } });
    expect(created.status).toBeLessThan(300);
    await vi.waitFor(() => expect(revalidations).toHaveLength(1));

    const bulk = await owner.call(bulkUpdate, "/api/admin/variants/bulk", { method: "PUT", body: { productId: product, rows: [{ id: variant, price: "52.00" }] } });
    expect(bulk.status).toBe(200);
    await vi.waitFor(() => expect(revalidations).toHaveLength(2));

    expect(revalidations).toEqual([
      ["PRODUCTS", "PRODUCT:pajamas"],
      ["PRODUCTS", "PRODUCT:pajamas"],
    ]);
  });

  it("product PUT publishes PRODUCTS and its (new) slug tag", async () => {
    const { product } = await seedProduct("pajamas");

    const response = await owner.call(productUpdate, `/api/admin/products/${product}`, { method: "PUT", params: { id: product }, body: { name: L("Pajamas", "بيجامة") } });

    expect(response.status).toBe(200);
    await vi.waitFor(() => expect(revalidations).toHaveLength(1));
    expect(revalidations).toEqual([["PRODUCTS", "PRODUCT:pajamas"]]);
  });

  it("product POST publishes PRODUCTS and the created slug's tag", async () => {
    const response = await owner.call(productCreate, "/api/admin/products", { method: "POST", body: { name: L("New", "جديد"), description: L("d", "و"), slug: "brand-new", categoryId } });

    expect(response.status).toBeLessThan(300);
    await vi.waitFor(() => expect(revalidations).toHaveLength(1));
    expect(revalidations).toEqual([["PRODUCTS", "PRODUCT:brand-new"]]);
  });
});

describe("what a slug cannot name publishes the catalog-wide tags", () => {
  it("lifecycle PUT", async () => {
    const { product } = await seedProduct("pajamas");

    const response = await owner.call(lifecycle, `/api/admin/products/${product}/lifecycle`, { method: "PUT", params: { id: product }, body: { lifecycle: "draft" } });

    expect(response.status).toBe(200);
    await vi.waitFor(() => expect(revalidations).toHaveLength(1));
    expect(revalidations).toEqual([["PRODUCTS", "PRODUCT_DETAILS"]]);
  });

  it("product DELETE and variant DELETE", async () => {
    const { product, variant } = await seedProduct("pajamas");

    expect((await owner.call(variantDelete, `/api/admin/variants/${variant}`, { method: "DELETE", params: { id: variant } })).status).toBeLessThan(300);
    await vi.waitFor(() => expect(revalidations).toHaveLength(1));
    expect((await owner.call(productDelete, `/api/admin/products/${product}`, { method: "DELETE", params: { id: product } })).status).toBeLessThan(300);
    await vi.waitFor(() => expect(revalidations).toHaveLength(2));

    expect(revalidations).toEqual([
      ["PRODUCTS", "PRODUCT_DETAILS"],
      ["PRODUCTS", "PRODUCT_DETAILS"],
    ]);
  });
});

describe("a failed slug lookup never fails the write", () => {
  it("variant PUT still answers 200 and falls back to the catalog-wide tags", async () => {
    const { variant } = await seedProduct("pajamas");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const find = ProductModel.find.bind(ProductModel);
    // Only the resolver's `{ slug: 1 }` lookup fails; every other product read in the request is untouched.
    vi.spyOn(ProductModel, "find").mockImplementation(((filter: never, projection?: unknown) => {
      if (JSON.stringify(projection) === JSON.stringify({ slug: 1 })) throw new Error("slug lookup failed");
      return find(filter, projection as never);
    }) as never);

    const response = await owner.call(variantUpdate, `/api/admin/variants/${variant}`, { method: "PUT", params: { id: variant }, body: { price: "70.00" } });

    expect(response.status).toBe(200);
    expect(Number((await VariantModel.findById(variant).lean())?.price)).toBe(70);
    await vi.waitFor(() => expect(revalidations).toHaveLength(1));
    expect(revalidations).toEqual([["PRODUCTS", "PRODUCT_DETAILS"]]);
    expect(warn).toHaveBeenCalled();
  });
});

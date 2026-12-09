import { beforeEach, describe, expect, it, vi } from "vitest";

const find = vi.fn();
vi.mock("../../catalog/product.schema", () => ({ ProductModel: { find: (...args: unknown[]) => ({ lean: () => find(...args) }) } }));

import { CacheTag } from "./cache-tag";
import { CATALOG_WIDE_TAGS, PRODUCT_DETAILS, PRODUCTS, productContentTags, productTag, tagsForProductIds } from "./catalog-tags";

describe("productTag — the contract the storefront implements identically", () => {
  it("uses a plain slug as is", () => {
    expect(productTag("pajamas")).toBe("PRODUCT:pajamas");
    expect(productTag("a")).toBe("PRODUCT:a");
    expect(productTag("winter-set-2")).toBe("PRODUCT:winter-set-2");
  });

  it("hashes anything that is not a plain slug (pinned vectors)", () => {
    expect(productTag("بيجامة-شتوي")).toBe("PRODUCT:#cb2e82db179a18b609ca57b7dfb38db9");
    expect(productTag("Gift Box")).toBe("PRODUCT:#add09629e18f77172f56917562543b1f");
  });

  it("hashes a slug that starts with a hyphen or is longer than 200 characters", () => {
    expect(productTag("-x")).toMatch(/^PRODUCT:#[0-9a-f]{32}$/);
    expect(productTag("a".repeat(200))).toBe(`PRODUCT:${"a".repeat(200)}`);
    expect(productTag("a".repeat(201))).toMatch(/^PRODUCT:#[0-9a-f]{32}$/);
  });
});

describe("tag sets", () => {
  it("names the catalog tags once, in the application's tag vocabulary", () => {
    expect(PRODUCTS).toBe(CacheTag.PRODUCTS);
    expect(PRODUCT_DETAILS).toBe(CacheTag.PRODUCT_DETAILS);
    expect(CATALOG_WIDE_TAGS).toEqual(["PRODUCTS", "PRODUCT_DETAILS"]);
  });

  it("productContentTags is the lists plus each product's page, deduplicated", () => {
    expect(productContentTags(["a", "b", "a"])).toEqual(["PRODUCTS", "PRODUCT:a", "PRODUCT:b"]);
    expect(productContentTags([])).toEqual(["PRODUCTS"]);
  });
});

describe("tagsForProductIds", () => {
  beforeEach(() => {
    find.mockReset();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  it("reads the slugs with one projected query over the distinct ids and returns the content tags", async () => {
    find.mockResolvedValue([{ slug: "tee" }, { slug: "Gift Box" }]);

    const tags = await tagsForProductIds(["p1", "p1", "p2"]);

    expect(find).toHaveBeenCalledTimes(1);
    expect(find).toHaveBeenCalledWith({ _id: { $in: ["p1", "p2"] } }, { slug: 1 });
    expect(tags).toEqual(["PRODUCTS", "PRODUCT:tee", "PRODUCT:#add09629e18f77172f56917562543b1f"]);
  });

  it("falls back to the catalog-wide tags — and does not throw — when the lookup fails", async () => {
    find.mockRejectedValue(new Error("connection reset"));

    await expect(tagsForProductIds(["p1"])).resolves.toEqual(["PRODUCTS", "PRODUCT_DETAILS"]);
    expect(console.warn).toHaveBeenCalledTimes(1);
  });

  it("returns a mutable copy of the fallback, never the shared constant", async () => {
    find.mockRejectedValue(new Error("x"));
    const tags = await tagsForProductIds(["p1"]);
    tags.push("MUTATED");
    expect(CATALOG_WIDE_TAGS).toEqual(["PRODUCTS", "PRODUCT_DETAILS"]);
  });
});

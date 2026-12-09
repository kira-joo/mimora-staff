/**
 * Every cache tag this application publishes (MDS §12) — exactly the tags routes emit, nothing speculative. Deliberately
 * never shared with `mimora-client` (the storefront) via a package: both apps hand-maintain the same tag names and are
 * contract-tested against each other, exactly as the restaurant pair does.
 *
 * The catalog tags are built by `catalog-tags.ts` (`PRODUCTS` lists, `PRODUCT_DETAILS` pages, `PRODUCT:<slug>` one page).
 */
export const CacheTag = {
  BRANDS: "BRANDS",
  CATEGORIES: "CATEGORIES",
  COLLECTIONS: "COLLECTIONS",
  CONTENT: "CONTENT",
  DELIVERY_ZONES: "DELIVERY_ZONES",
  FULFILMENT_SETTINGS: "FULFILMENT_SETTINGS",
  OPERATING_HOURS: "OPERATING_HOURS",
  PAGES: "PAGES",
  PAYMENT_SETTINGS: "PAYMENT_SETTINGS",
  PICKUP_LOCATIONS: "PICKUP_LOCATIONS",
  PRODUCTS: "PRODUCTS",
  PRODUCT_DETAILS: "PRODUCT_DETAILS",
  PROMOTIONS: "PROMOTIONS",
  SIZE_GUIDES: "SIZE_GUIDES",
  STORE_PROFILE: "STORE_PROFILE",
} as const;

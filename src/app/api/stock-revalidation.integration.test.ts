import { Decimal } from "decimal.js";
import mongoose from "mongoose";
import { toMoney } from "@kira-joo/toolkit-common";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { connectToDatabase } from "src/server/core/db/connect";
import { CustomerModel } from "src/server/identity/customer.schema";
import { CartModel } from "src/server/commerce/cart.schema";
import { CartLineModel, buildCartLineIdentityKey } from "src/server/commerce/cart-line.schema";
import { OrderModel, OrderLineModel } from "src/server/commerce/order.schema";
import { OrderSequenceModel } from "src/server/commerce/order-sequence.schema";
import { VariantModel } from "src/server/catalog/variant.schema";
import { ProductModel } from "src/server/catalog/product.schema";
import { PageModel } from "src/server/content/page.schema";
import { FulfilmentSettingsModel } from "src/server/fulfilment/fulfilment-settings.schema";
import { PickupLocationModel } from "src/server/fulfilment/pickup-location.schema";
import { PaymentSettingsModel } from "src/server/fulfilment/payment-settings.schema";
import { RateLimitModel } from "src/server/core/rate-limit/rate-limit.schema";
import { removeHarnessStaff, signInAsOwner, type AdminCaller, type RouteHandler } from "./admin/test-support/admin-route-harness";
import { callShopRoute, type ShopRouteHandler } from "./shop/test-support/shop-route-harness";

/**
 * Stock moves are NOT published. The listing's purchasable and low-stock signals may be up to the storefront's live TTL
 * (120 s) stale by owner decision, and purchasability is re-validated server-side by the cart quote and,
 * atomically, at order placement — so no route that only moves stock declares `revalidateTags`. Each case below proves the route still moves
 * stock correctly AND publishes nothing; the control at the end proves the capture below can see a publication, so
 * "nothing" is a measurement and not a broken spy.
 *
 *   place order (shop) · customer cancel (shop) · staff status -> CANCELLED / CONFIRMED (admin)
 *   expire-unpaid (admin) · inventory adjust and bulk-adjust (admin) · return receive (admin: source-level, below)
 */
vi.mock("next/headers", async () => {
  const { harnessCookieJar } = await import("./admin/test-support/admin-route-harness");
  return { cookies: async () => ({ set: () => undefined, get: (name: string) => (harnessCookieJar.has(name) ? { name, value: harnessCookieJar.get(name)! } : undefined) }) };
});

process.env.MONGODB_URI ??= "mongodb://localhost:27020/store-platform-staff-test?replicaSet=rs0&directConnection=true";
process.env.MONGODB_DB ??= "store-platform-staff-test";
process.env.CUSTOMER_JWT_SECRET ??= "test-customer-secret-at-least-32-characters-long";
process.env.STAFF_JWT_SECRET ??= "test-staff-secret-at-least-32-characters-long";

const placeOrder = (await import("./shop/orders/route")).POST as ShopRouteHandler;
const customerCancel = (await import("./shop/orders/[orderNumber]/cancel/route")).POST as ShopRouteHandler;
const adminStatus = (await import("./admin/orders/[id]/status/route")).PUT as RouteHandler;
const adminExpire = (await import("./admin/orders/expire-unpaid/route")).POST as RouteHandler;
const adjustStock = (await import("./admin/inventory/[id]/adjust/route")).PUT as RouteHandler;
const bulkAdjustStock = (await import("./admin/inventory/bulk-adjust/route")).PUT as RouteHandler;
const variantUpdate = (await import("./admin/variants/[id]/route")).PUT as RouteHandler;

const realFetch = globalThis.fetch;
const revalidations: Array<{ tags: string[] }> = [];
let owner: AdminCaller;

const wipe = () =>
  Promise.all([
    CustomerModel.deleteMany({}),
    CartModel.deleteMany({}),
    CartLineModel.deleteMany({}),
    OrderModel.deleteMany({}),
    OrderLineModel.deleteMany({}),
    OrderSequenceModel.deleteMany({}),
    VariantModel.deleteMany({}),
    ProductModel.deleteMany({}),
    PickupLocationModel.deleteMany({}),
    FulfilmentSettingsModel.deleteMany({}),
    PaymentSettingsModel.deleteMany({}),
    PageModel.deleteMany({}),
    RateLimitModel.deleteMany({}),
  ]);

beforeAll(async () => {
  await connectToDatabase();
  owner = await signInAsOwner();
});
afterAll(async () => {
  await Promise.all([wipe(), removeHarnessStaff()]);
  await mongoose.disconnect();
});
beforeEach(async () => {
  await wipe();
  revalidations.length = 0;
  process.env.STOREFRONT_REVALIDATE_URL = "http://storefront.test/api/revalidate";
  process.env.REVALIDATE_SECRET = "test-revalidate-secret";
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).startsWith("http://storefront.test/")) {
      revalidations.push(JSON.parse(String(init?.body)));
      return new Response(null, { status: 200 });
    }
    return realFetch(url, init);
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

/** Revalidation is published after the response is built; give a would-be (wrong) publish time to land before asserting none. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 60));
const publishedTags = () => revalidations.map((entry) => entry.tags);

async function seedShop(stock = 10) {
  await PageModel.create({ slug: "terms", title: { en: "Terms", ar: "الشروط" }, content: { en: "Terms.", ar: "الشروط." }, published: true, version: 1 });
  await FulfilmentSettingsModel.create({ deliveryEnabled: true, pickupEnabled: true, shippingFeeMode: "FLAT", flatShippingFee: new Decimal("5.00"), defaultDispatchLeadDays: 2, cutoffTime: "14:00", orderMinimum: new Decimal("0"), customerCancelWindowMinutes: 30, tax: { mode: "INCLUDED", rate: 0 } });
  await PaymentSettingsModel.create({ methods: [{ method: "INSTAPAY", enabled: true, order: 0, requiresProof: true, requiresProviderIntegration: false, destination: { number: "01000000000" } }] });
  const location = await PickupLocationModel.create({ name: { en: "Main", ar: "الرئيسي" }, address: { en: "1 St", ar: "١" }, phone: "555-0100", active: true });
  const product = await ProductModel.create({ slug: "tee", categoryId: new mongoose.Types.ObjectId(), name: { en: "Tee", ar: "قميص" }, lifecycle: "published" });
  const variant = await VariantModel.create({ productId: product._id, sku: "TEE-1", variantKey: "tee-1", stock, price: toMoney("100.00"), backorderPolicy: "DENY" });
  const customer = await CustomerModel.create({ phone: `+2010${Math.floor(Math.random() * 100000000)}`, passwordHash: "x", name: "Customer", tokenVersion: 1 });
  const cart = await CartModel.create({ customerId: customer._id, fulfilmentDraft: { mode: "PICKUP", pickupLocationId: location._id } });
  return { customer, variant, cart };
}

async function fillCart(cartId: mongoose.Types.ObjectId, variantId: mongoose.Types.ObjectId, quantity: number) {
  await CartLineModel.create({ cartId, variantId, quantity, lineIdentityKey: buildCartLineIdentityKey(cartId, variantId, undefined) });
}

async function place(customerId: string) {
  return callShopRoute(placeOrder, "/api/shop/orders", { method: "POST", customerId, headers: { "Idempotency-Key": crypto.randomUUID() }, body: { paymentMethod: "INSTAPAY", termsVersionAccepted: 1 } });
}

async function placedOrder(quantity = 2) {
  const shop = await seedShop();
  await fillCart(shop.cart._id, shop.variant._id, quantity);
  const response = await place(shop.customer._id.toString());
  expect(response.status).toBe(201);
  return { ...shop, orderNumber: response.body.orderNumber as string, orderId: response.body.orderId as string };
}

describe("placing an order publishes nothing", () => {
  it("decrements stock and declares no tags", async () => {
    const shop = await seedShop();
    await fillCart(shop.cart._id, shop.variant._id, 2);

    const response = await place(shop.customer._id.toString());

    expect(response.status).toBe(201);
    expect((await VariantModel.findById(shop.variant._id).lean())?.stock).toBe(8);
    await settle();
    expect(publishedTags()).toEqual([]);
  });

  it("a refused order (more than the stock on hand) leaves stock untouched and declares nothing", async () => {
    const shop = await seedShop(1);
    await fillCart(shop.cart._id, shop.variant._id, 5);

    const response = await place(shop.customer._id.toString());

    expect(response.status).toBeGreaterThanOrEqual(400);
    expect((await VariantModel.findById(shop.variant._id).lean())?.stock).toBe(1);
    await settle();
    expect(revalidations).toEqual([]);
  });
});

describe("cancelling an order publishes nothing", () => {
  it("customer cancel: stock returns and no tags are declared", async () => {
    const order = await placedOrder();
    expect((await VariantModel.findById(order.variant._id).lean())?.stock).toBe(8);

    const response = await callShopRoute(customerCancel, `/api/shop/orders/${order.orderNumber}/cancel`, { method: "POST", customerId: order.customer._id.toString(), params: { orderNumber: order.orderNumber }, body: { reason: "changed my mind" } });

    expect(response.status).toBe(200);
    expect((await VariantModel.findById(order.variant._id).lean())?.stock).toBe(10);
    await settle();
    expect(publishedTags()).toEqual([]);
  });

  it("customer cancel of an order that cannot be cancelled is refused, keeps the stock and declares nothing", async () => {
    const order = await placedOrder();
    await OrderModel.updateOne({ orderNumber: order.orderNumber }, { $set: { status: "DELIVERED" } });

    const response = await callShopRoute(customerCancel, `/api/shop/orders/${order.orderNumber}/cancel`, { method: "POST", customerId: order.customer._id.toString(), params: { orderNumber: order.orderNumber }, body: {} });

    expect(response.status).toBeGreaterThanOrEqual(400);
    expect((await VariantModel.findById(order.variant._id).lean())?.stock).toBe(8);
    await settle();
    expect(revalidations).toEqual([]);
  });

  it("staff status -> CANCELLED: stock returns and no tags are declared", async () => {
    const order = await placedOrder();

    const response = await owner.call(adminStatus, `/api/admin/orders/${order.orderId}/status`, { method: "PUT", params: { id: order.orderId }, body: { status: "CANCELLED", reason: "out of the colour" } });

    expect(response.status).toBe(200);
    expect((await VariantModel.findById(order.variant._id).lean())?.stock).toBe(10);
    await settle();
    expect(publishedTags()).toEqual([]);
  });

  it("staff status -> a transition that holds the stock (CONFIRMED) keeps it and declares nothing", async () => {
    const order = await placedOrder();
    // A payment-policy order is only confirmed once staff have verified some payment.
    const placed = await OrderModel.findOne({ orderNumber: order.orderNumber }).lean();
    await OrderModel.updateOne({ _id: placed!._id }, { $set: { "payment.status": "PARTIALLY_PAID", "payment.amountReceived": 10 } });

    const response = await owner.call(adminStatus, `/api/admin/orders/${order.orderId}/status`, { method: "PUT", params: { id: order.orderId }, body: { status: "CONFIRMED" } });

    expect(response.status).toBe(200);
    expect((await VariantModel.findById(order.variant._id).lean())?.stock).toBe(8);
    await settle();
    expect(revalidations).toEqual([]);
  });
});

describe("the unpaid-order sweep publishes nothing, whether or not it cancelled something", () => {
  async function seedExpiredOrder() {
    await PaymentSettingsModel.deleteMany({});
    await PaymentSettingsModel.create({ methods: [{ method: "WALLET_TRANSFER", enabled: true, order: 0, requiresProof: true, autoCancelMinutes: 60 }] });
    return OrderModel.create({
      orderNumber: `ORD-${new mongoose.Types.ObjectId().toString().toUpperCase()}`,
      idempotencyKey: `k-${new mongoose.Types.ObjectId()}`,
      guestPhone: "+201000000000",
      status: "PLACED",
      placedAt: new Date(Date.now() - 3 * 60 * 60_000),
      subtotal: new Decimal("10.00"),
      total: new Decimal("10.00"),
      fulfilment: { mode: "PICKUP", fee: toMoney("0.00") },
      payment: { method: "WALLET_TRANSFER", status: "AWAITING_PAYMENT" },
      timeline: [{ type: "ORDER_PLACED", at: new Date(), actorType: "CUSTOMER" }],
    });
  }

  it("admin sweep that cancelled an order declares no tags", async () => {
    await seedExpiredOrder();
    const response = await owner.call(adminExpire, "/api/admin/orders/expire-unpaid", { method: "POST" });
    expect((await response.json()).cancelled).toHaveLength(1);
    await settle();
    expect(publishedTags()).toEqual([]);
  });

  it("admin sweep that found nothing declares nothing", async () => {
    await PaymentSettingsModel.create({ methods: [{ method: "WALLET_TRANSFER", enabled: true, order: 0, requiresProof: true, autoCancelMinutes: 60 }] });
    const response = await owner.call(adminExpire, "/api/admin/orders/expire-unpaid", { method: "POST" });
    expect((await response.json()).cancelled).toEqual([]);
    await settle();
    expect(revalidations).toEqual([]);
  });

  it("admin sweep run twice: the second run cancels nothing, and neither run declares anything", async () => {
    await seedExpiredOrder();
    const first = await owner.call(adminExpire, "/api/admin/orders/expire-unpaid", { method: "POST" });
    expect((await first.json()).cancelled).toHaveLength(1);
    await settle();
    expect(revalidations).toEqual([]);

    const second = await owner.call(adminExpire, "/api/admin/orders/expire-unpaid", { method: "POST" });
    expect((await second.json()).cancelled).toEqual([]);
    await settle();
    expect(revalidations).toEqual([]);
  });
});

describe("inventory adjustments publish nothing", () => {
  it("a single adjustment moves the stock and declares no tags", async () => {
    const shop = await seedShop(10);

    const response = await owner.call(adjustStock, `/api/admin/inventory/${shop.variant._id}/adjust`, { method: "PUT", params: { id: shop.variant._id.toString() }, body: { delta: -3, reason: "DAMAGE", note: "Dropped" } });

    expect(response.status).toBe(200);
    expect((await VariantModel.findById(shop.variant._id).lean())?.stock).toBe(7);
    await settle();
    expect(revalidations).toEqual([]);
  });

  it("a bulk adjustment moves the stock and declares no tags", async () => {
    const shop = await seedShop(10);

    const response = await owner.call(bulkAdjustStock, "/api/admin/inventory/bulk-adjust", { method: "PUT", body: { items: [{ variantId: shop.variant._id.toString(), delta: 5, reason: "RECEIPT" }] } });

    expect(response.status).toBe(200);
    expect((await VariantModel.findById(shop.variant._id).lean())?.stock).toBe(15);
    await settle();
    expect(revalidations).toEqual([]);
  });
});

describe("the capture can see a publication, and no stock-only route declares tags", () => {
  it("CONTROL: a variant price edit (catalog content) is published — so the empty captures above are a measurement", async () => {
    const shop = await seedShop(10);

    const response = await owner.call(variantUpdate, `/api/admin/variants/${shop.variant._id}`, { method: "PUT", params: { id: shop.variant._id.toString() }, body: { price: "120.00" } });

    expect(response.status).toBe(200);
    await vi.waitFor(() => expect(revalidations).toHaveLength(1));
    expect(publishedTags()).toEqual([["PRODUCTS", "PRODUCT:tee"]]);
  });

  it("source guard: the stock-only routes (including return receive, which needs a whole return flow to drive) declare no revalidateTags", () => {
    const routes = [
      "shop/orders/route.ts",
      "shop/orders/[orderNumber]/cancel/route.ts",
      "admin/orders/[id]/status/route.ts",
      "admin/orders/expire-unpaid/route.ts",
      "admin/inventory/[id]/adjust/route.ts",
      "admin/inventory/bulk-adjust/route.ts",
      "admin/returns/[id]/receive/route.ts",
    ];
    for (const route of routes) {
      const source = readFileSync(path.join(__dirname, route), "utf8");
      // Comments may mention the word; a declaration is `revalidateTags:` at the start of a line.
      expect(source, route).not.toMatch(/^\s*revalidateTags\s*:/m);
    }
  });
});

import mongoose from "mongoose";
import { Decimal } from "decimal.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { connectToDatabase } from "src/server/core/db/connect";
import { OrderModel } from "src/server/commerce/order.schema";
import { CustomerModel } from "src/server/identity/customer.schema";
import { ShipmentTrackingCacheModel } from "src/server/fulfilment/tracking/shipment-tracking-cache.schema";
import { deriveOrderAccessToken } from "src/server/shop/order/order-access-token";
import { AppPermission, CustomPermission } from "src/common/authorization/authorization-registry";
import { createRepositoryCacheStore } from "src/server/fulfilment/tracking/shipment-tracking-cache-store";
import { cacheKey, createShipmentTrackingService } from "src/server/fulfilment/tracking/shipment-tracking-service";
import type { ProviderOutcome } from "src/server/fulfilment/tracking/tracking.types";
import { callShopRoute, type ShopRouteHandler } from "../../shop/test-support/shop-route-harness";
import { removeHarnessStaff, signInAsOwner, signInWithPermissions, type AdminCaller, type RouteHandler } from "../test-support/admin-route-harness";

/**
 * Shipment tracking through the real admin and shop routes. The provider registry is replaced by a fake — the live
 * carrier endpoint is never called from a test.
 */
vi.mock("next/headers", async () => {
  const { harnessCookieJar } = await import("../test-support/admin-route-harness");
  return { cookies: async () => ({ set: () => undefined, get: (name: string) => (harnessCookieJar.has(name) ? { name, value: harnessCookieJar.get(name)! } : undefined) }) };
});

const fake = vi.hoisted(() => ({ outcome: { kind: "not_found" } as unknown, calls: 0 }));
vi.mock("src/server/fulfilment/tracking/provider-registry", () => ({
  getTrackingProvider: (id: string) =>
    id === "egypt-post"
      ? {
          id: "egypt-post",
          label: "Egypt Post",
          fetchTracking: async () => {
            fake.calls += 1;
            return fake.outcome;
          },
        }
      : undefined,
}));

process.env.MONGODB_URI ??= "mongodb://localhost:27020/store-platform-staff-test?replicaSet=rs0&directConnection=true";
process.env.MONGODB_DB ??= "store-platform-staff-test";
process.env.STAFF_JWT_SECRET ??= "test-staff-secret-at-least-32-characters-long";
process.env.CUSTOMER_JWT_SECRET ??= "test-customer-secret-at-least-32-characters-long";

const getAdmin = (await import("./[id]/shipment-tracking/route")).GET as RouteHandler;
const refreshAdmin = (await import("./[id]/shipment-tracking/refresh/route")).POST as RouteHandler;
const getShop = (await import("../../shop/orders/[orderNumber]/shipment-tracking/route")).GET as unknown as ShopRouteHandler;

const DELIVERED: ProviderOutcome = {
  kind: "found",
  tracking: {
    status: "delivered",
    currentDescription: "تم تسليم الشحنة",
    caseText: "1",
    events: [
      { description: "تم استلام الشحنة من العميل", stage: "تم استلام الشحنة", step: 2, date: "29 نوفمبر 2026", time: "10:21 صباحاً", occurredAt: "2026-11-29T08:21:00.000Z", country: "مصر", city: "الجيزة", location: "خالد بن الوليد", isCurrent: false, isFinished: true },
      { description: "تم تسليم الشحنة", stage: "تم التسليم", step: 5, date: "02 ديسمبر 2026", time: "02:42 مساءً", occurredAt: "2026-12-02T12:42:00.000Z", country: "مصر", city: "اسيوط", location: null, isCurrent: true, isFinished: false },
    ],
  },
};

const clean = () => Promise.all([OrderModel.deleteMany({}), CustomerModel.deleteMany({}), ShipmentTrackingCacheModel.deleteMany({}), removeHarnessStaff()]);
beforeAll(connectToDatabase);
afterAll(async () => {
  await clean();
  await mongoose.disconnect();
});
beforeEach(async () => {
  await clean();
  fake.outcome = DELIVERED;
  fake.calls = 0;
});

const snapshot = (overrides: Record<string, unknown> = {}) => ({
  carrierKey: "egypt-post",
  carrierName: "Egypt Post",
  trackingNumber: "EJ609907743EG",
  url: "https://egyptpost.example/track/EJ609907743EG",
  integration: "api" as const,
  provider: "egypt-post" as const,
  logoUrl: "https://egyptpost.example/logo.png",
  updatedAt: new Date(),
  ...overrides,
});

function seed(overrides: Record<string, unknown> = {}) {
  return OrderModel.create({
    orderNumber: `ORD-${new mongoose.Types.ObjectId().toString().toUpperCase()}`,
    idempotencyKey: `k-${new mongoose.Types.ObjectId()}`,
    guestName: "Mona Adel",
    guestPhone: "+201000000001",
    status: "SHIPPED",
    placedAt: new Date(),
    subtotal: new Decimal("100"),
    total: new Decimal("100"),
    fulfilment: { mode: "DELIVERY", fee: new Decimal("0"), zone: "Cairo", addressSnapshot: { recipientName: "Sara", phone: "+201000000002", addressLine1: "1 Nile", city: "Cairo", governorate: "Cairo" } },
    payment: { method: "COD", status: "NOT_REQUIRED" },
    tracking: snapshot(),
    ...overrides,
  });
}

const adminGet = async (caller: AdminCaller, id: string) => caller.call(getAdmin, `/api/admin/orders/${id}/shipment-tracking`, { params: { id } }) ;
const adminRefresh = async (caller: AdminCaller, id: string) => caller.call(refreshAdmin, `/api/admin/orders/${id}/shipment-tracking/refresh`, { method: "POST", params: { id } }) ;
const shopGet = (orderNumber: string, init: { customerId?: string; headers?: Record<string, string> } = {}) => callShopRoute(getShop, `/api/shop/orders/${orderNumber}/shipment-tracking`, { params: { orderNumber }, ...init });

describe("GET /api/admin/orders/:id/shipment-tracking", () => {
  it("returns the carrier, the fallback link and the normalized timeline for an api carrier", async () => {
    const order = await seed();
    const response = await adminGet(await signInAsOwner(), order._id.toString());
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.shipment).toMatchObject({
      carrier: { key: "egypt-post", name: "Egypt Post", logoUrl: "https://egyptpost.example/logo.png", integration: "api" },
      trackingNumber: "EJ609907743EG",
      trackingUrl: "https://egyptpost.example/track/EJ609907743EG",
      tracking: { availability: "ok", stale: false, status: "delivered", currentDescription: "تم تسليم الشحنة" },
    });
    expect(body.shipment.tracking.events).toHaveLength(2);
    expect(body.shipment.tracking.events[1].description).toBe("تم تسليم الشحنة");
  });

  it("caches: a second read does not call the provider again", async () => {
    const order = await seed();
    const owner = await signInAsOwner();
    await adminGet(owner, order._id.toString());
    await adminGet(owner, order._id.toString());
    expect(fake.calls).toBe(1);
  });

  it("a link carrier has the link and no tracking, and never touches a provider", async () => {
    const order = await seed({ tracking: snapshot({ integration: "link", provider: undefined, logoUrl: undefined }) });
    const body = await (await adminGet(await signInAsOwner(), order._id.toString())).json();
    expect(body.shipment).toMatchObject({ carrier: { integration: "link", logoUrl: null }, tracking: null });
    expect(fake.calls).toBe(0);
  });

  it("an order with no tracking is { shipment: null }", async () => {
    const order = await seed({ tracking: undefined });
    expect(await (await adminGet(await signInAsOwner(), order._id.toString())).json()).toEqual({ shipment: null });
  });

  it("a provider failure is a 200 'unavailable', never a 5xx", async () => {
    fake.outcome = { kind: "unavailable", reason: "blocked" };
    const order = await seed();
    const response = await adminGet(await signInAsOwner(), order._id.toString());
    expect(response.status).toBe(200);
    expect((await response.json()).shipment.tracking).toMatchObject({ availability: "unavailable", stale: false, fetchedAt: null, status: "unknown", events: [] });
  });

  it("an unknown order is 404", async () => {
    expect((await adminGet(await signInAsOwner(), new mongoose.Types.ObjectId().toString())).status).toBe(404);
  });

  it("NEGATIVE: staff without Order.read is refused (403)", async () => {
    const order = await seed();
    const caller = await signInWithPermissions([CustomPermission.ORDER_TRANSITION]);
    expect((await adminGet(caller, order._id.toString())).status).toBe(403);
    expect(fake.calls).toBe(0);
  });
});

describe("POST /api/admin/orders/:id/shipment-tracking/refresh", () => {
  it("bypasses the cache, then throttles the second refresh with a 429", async () => {
    const order = await seed();
    const owner = await signInAsOwner();
    await adminGet(owner, order._id.toString());
    expect(fake.calls).toBe(1);

    const first = await adminRefresh(owner, order._id.toString());
    expect(first.status).toBe(200);
    expect(fake.calls).toBe(2);
    expect((await first.json()).shipment.tracking.status).toBe("delivered");

    const second = await adminRefresh(owner, order._id.toString());
    expect(second.status).toBe(429);
    expect(fake.calls).toBe(2);
  });

  it("a failing provider on refresh keeps the previous data, marked stale", async () => {
    const order = await seed();
    const owner = await signInAsOwner();
    await adminGet(owner, order._id.toString());
    fake.outcome = { kind: "unavailable", reason: "timeout" };
    const body = await (await adminRefresh(owner, order._id.toString())).json();
    expect(body.shipment.tracking).toMatchObject({ availability: "ok", stale: true, status: "delivered" });
  });

  it("NEGATIVE: staff who can read orders but lack Order.transition cannot refresh (403) and nothing is fetched", async () => {
    const order = await seed();
    const reader = await signInWithPermissions([AppPermission.ORDER.READ_ONE]);
    expect((await adminRefresh(reader, order._id.toString())).status).toBe(403);
    expect(fake.calls).toBe(0);
    expect((await adminGet(reader, order._id.toString())).status).toBe(200);
  });
});

describe("GET /api/shop/orders/:orderNumber/shipment-tracking", () => {
  const customer = () => CustomerModel.create({ phone: `+2010${Math.floor(Math.random() * 100000000)}`, passwordHash: "x", name: "Test Customer" });
  const tokenHeader = (order: { _id: mongoose.Types.ObjectId }) => ({ "x-order-access-token": deriveOrderAccessToken(order._id.toString()) });

  it("the owning customer sees the shipment, including Arabic event text verbatim", async () => {
    const owner = await customer();
    const order = await seed({ customerId: owner._id, guestName: undefined, guestPhone: undefined });
    const { status, body } = await shopGet(order.orderNumber, { customerId: owner._id.toString() });
    expect(status).toBe(200);
    expect(body.shipment.tracking.events[1].description).toBe("تم تسليم الشحنة");
    expect(body.shipment.carrier.name).toBe("Egypt Post");
  });

  it("a guest holding the order's access token sees it", async () => {
    const order = await seed();
    const { status, body } = await shopGet(order.orderNumber, { headers: tokenHeader(order) });
    expect(status).toBe(200);
    expect(body.shipment.tracking.status).toBe("delivered");
  });

  it("no tracking entered is { shipment: null }; a provider failure is 200 unavailable", async () => {
    const bare = await seed({ tracking: undefined });
    expect((await shopGet(bare.orderNumber, { headers: tokenHeader(bare) })).body).toEqual({ shipment: null });

    fake.outcome = { kind: "unavailable", reason: "rate_limited" };
    const order = await seed();
    const { status, body } = await shopGet(order.orderNumber, { headers: tokenHeader(order) });
    expect(status).toBe(200);
    expect(body.shipment.tracking.availability).toBe("unavailable");
  });

  it("NEGATIVE: another customer's order is the same 404 as a missing one, and the provider is never called", async () => {
    const owner = await customer();
    const stranger = await customer();
    const order = await seed({ customerId: owner._id, guestName: undefined, guestPhone: undefined });
    const other = await shopGet(order.orderNumber, { customerId: stranger._id.toString() });
    const missing = await shopGet("ORD-DOES-NOT-EXIST", { customerId: stranger._id.toString() });
    expect(other.status).toBe(404);
    expect(missing.status).toBe(404);
    expect(other.body).toEqual(missing.body);
    expect(fake.calls).toBe(0);
  });

  it("NEGATIVE: a guest order without the token, with another order's token, or opened by a customer session is 404", async () => {
    const order = await seed();
    const elsewhere = await seed();
    expect((await shopGet(order.orderNumber)).status).toBe(404);
    expect((await shopGet(order.orderNumber, { headers: tokenHeader(elsewhere) })).status).toBe(404);
    const someone = await customer();
    expect((await shopGet(order.orderNumber, { customerId: someone._id.toString() })).status).toBe(404);
    expect(fake.calls).toBe(0);
  });

  it("NEGATIVE: a token never opens a customer-owned order", async () => {
    const owner = await customer();
    const order = await seed({ customerId: owner._id, guestName: undefined, guestPhone: undefined });
    expect((await shopGet(order.orderNumber, { headers: tokenHeader(order) })).status).toBe(404);
  });
});

describe("MongoDB shipment refresh coordination", () => {
  const subject = { provider: "egypt-post", trackingNumber: "EJ609907743EG" };
  if (DELIVERED.kind !== "found") throw new Error("Expected delivered fixture");
  const deliveredTracking = DELIVERED.tracking;
  const transit = { ...deliveredTracking, status: "in_transit" as const, events: DELIVERED.tracking.events.slice(0, 1) };

  function services(fetchTracking: (barcode: string) => Promise<ProviderOutcome>) {
    let timestamp = Date.now();
    const make = () => createShipmentTrackingService({
      store: createRepositoryCacheStore(),
      getProvider: () => ({ id: "egypt-post", label: "Egypt Post", fetchTracking }),
      now: () => new Date(timestamp),
    });
    return { first: make(), second: make(), advance: (ms: number) => { timestamp += ms; } };
  }

  it("persists first lookups, advances only metadata on identical data, then persists delivery permanently", async () => {
    let outcome: ProviderOutcome = { kind: "found", tracking: transit };
    const fetch = vi.fn(async () => outcome);
    const { first, second, advance } = services(fetch);
    const key = cacheKey(subject);
    const read = () => ShipmentTrackingCacheModel.findOne({ key }).lean().orFail();
    await first.get(subject);
    const initial = await read();
    expect(initial.lastGood?.tracking).toEqual(transit);
    expect(initial.expiresAt).toBeUndefined();

    advance(299_999);
    await second.get({ ...subject, trackingNumber: " ej609907743eg " });
    expect(fetch).toHaveBeenCalledTimes(1);

    advance(1);
    const writes = vi.spyOn(ShipmentTrackingCacheModel.collection, "findOneAndUpdate");
    try {
      await second.get(subject);
      expect(fetch).toHaveBeenCalledTimes(2);
      const update = writes.mock.calls.at(-1)?.[1];
      expect(update).toMatchObject({ $set: { "lastGood.fetchedAt": expect.any(Date) } });
      expect(update).not.toHaveProperty(["$set", "lastGood.tracking"]);
      expect((await read()).lastGood!.fetchedAt.getTime()).toBe(initial.lastGood!.fetchedAt.getTime() + 300_000);
    } finally {
      writes.mockRestore();
    }

    outcome = DELIVERED;
    advance(300_000);
    await first.get(subject);
    expect(await read()).toMatchObject({ deliveredAt: expect.any(Date), lastGood: { tracking: { status: "delivered", events: deliveredTracking.events } } });
    advance(365 * 24 * 60 * 60_000);
    expect(await second.get(subject)).toMatchObject({ status: "delivered" });
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it.each(["cold", "stale"])("joins a concurrent %s refresh across instances while a different barcode proceeds", async (cacheState) => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const fetch = vi.fn(async (barcode: string) => {
      if (barcode === subject.trackingNumber) await gate;
      return DELIVERED;
    });
    const { first, second, advance } = services(fetch);
    if (cacheState === "stale") {
      fetch.mockResolvedValueOnce({ kind: "found", tracking: transit });
      expect(await first.get(subject)).toMatchObject({ status: "in_transit" });
      advance(300_000);
      fetch.mockClear();
    }
    const pending = first.get(subject);
    try {
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
      const same = second.get(subject);
      const other = await second.get({ ...subject, trackingNumber: "EJ000000001EG" });
      expect(other.status).toBe("delivered");
      expect(fetch.mock.calls.map(([barcode]) => barcode)).toEqual([subject.trackingNumber, "EJ000000001EG"]);
      release();
      expect(await same).toMatchObject({ status: "delivered" });
    } finally {
      release();
      await pending;
    }
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("reclaims an expired lease and fences a late write from its former owner", async () => {
    const first = createRepositoryCacheStore();
    const second = createRepositoryCacheStore();
    const now = new Date();
    const before = new Date(now.getTime() - 40_000);
    const expired = { token: "expired", expiresAt: new Date(now.getTime() - 1) };
    const active = { token: "active", expiresAt: new Date(now.getTime() + 40_000) };
    expect(await first.claimRefresh(subject, null, expired, before)).toBe(true);
    expect(await second.claimRefresh(subject, null, active, now)).toBe(true);
    await expect(first.save(subject, expired, { lastOutcome: "not_found", fetchedAt: before }, null)).rejects.toThrow("lease expired");
    await second.save(subject, active, { lastOutcome: "found", fetchedAt: now, lastGood: { tracking: transit, fetchedAt: now } }, null);
    expect(await first.claimRefresh(subject, null, expired, now)).toBe(false);
    expect(await first.read(cacheKey(subject))).toMatchObject({ lastOutcome: "found", lastGood: { tracking: transit } });
  });
});

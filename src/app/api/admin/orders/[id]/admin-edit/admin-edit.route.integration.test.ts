// Production loads this once in src/instrumentation.ts; a test file has no instrumentation hook.
import "reflect-metadata";
import mongoose from "mongoose";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AppPermission, CustomPermission } from "src/common/authorization/authorization-registry";
import { StockMovementModel } from "src/server/catalog/stock-movement.schema";
import { OrderModel } from "src/server/commerce/order.schema";
import { ActivityLogModel } from "src/server/core/activity-log.schema";
import { connectToDatabase } from "src/server/core/db/connect";
import { STAFF_SESSION_COOKIE } from "src/server/core/auth/staff-auth.constants";
import { placeGuestOrder, seedWorld, stockOf, wipe, type World } from "src/server/admin/orders/admin-edit/admin-edit-fixtures";
import { deriveOrderAccessToken } from "src/server/shop/order/order-access-token";
import { harnessCookieJar, removeHarnessStaff, signInWithPermissions, type AdminCaller, type RouteHandler } from "../../../test-support/admin-route-harness";

process.env.MONGODB_URI ??= "mongodb://localhost:27020/store-platform-staff-test?replicaSet=rs0&directConnection=true";
process.env.MONGODB_DB ??= "store-platform-staff-test";
process.env.STORE_TIMEZONE = "Africa/Cairo";
process.env.CUSTOMER_JWT_SECRET ??= "test-customer-secret-at-least-32-characters-long";
process.env.STAFF_JWT_SECRET ??= "test-staff-secret-at-least-32-characters-long";

vi.mock("next/headers", async () => {
  const { harnessCookieJar: jar } = await import("../../../test-support/admin-route-harness");
  return { cookies: async () => ({ set: () => undefined, get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined) }) };
});

const { GET, POST, PUT } = (await import("./route")) as unknown as Record<"GET" | "POST" | "PUT", RouteHandler>;
const { GET: INVOICE } = (await import("../invoice/route")) as unknown as { GET: RouteHandler };
const { GET: PACKING_SLIP } = (await import("../packing-slip/route")) as unknown as { GET: RouteHandler };
const { GET: SHOP_ORDER } = (await import("src/app/api/shop/orders/[orderNumber]/route")) as unknown as { GET: RouteHandler };

let world: World;
let staff: AdminCaller;
beforeAll(async () => {
  await connectToDatabase();
});
afterAll(async () => {
  await Promise.all([wipe(), removeHarnessStaff()]);
  await mongoose.disconnect();
});
beforeEach(async () => {
  await wipe();
  world = await seedWorld();
  staff = await signInWithPermissions([AppPermission.ORDER.READ_ONE, CustomPermission.ORDER_EDIT, AppPermission.ORDER.READ_ONE]);
});

const path = (id: string) => `/api/admin/orders/${id}/admin-edit`;
const idOf = (variant: { _id: unknown }) => String(variant._id);

async function open(caller: AdminCaller, id: string) {
  const response = await caller.call(GET, path(id), { params: { id } });
  return { response, editable: response.status === 200 ? await response.clone().json() : undefined };
}
const preview = (caller: AdminCaller, id: string, body: unknown) => caller.call(POST, path(id), { method: "POST", params: { id }, body });
const save = (caller: AdminCaller, id: string, body: unknown, headers?: Record<string, string>) => caller.call(PUT, path(id), { method: "PUT", params: { id }, body, headers });

describe("permissions", () => {
  it("401 without a session on every handler; nothing is read or written", async () => {
    const { orderId } = await placeGuestOrder(world);
    harnessCookieJar.delete(STAFF_SESSION_COOKIE);
    for (const [handler, method] of [[GET, "GET"], [POST, "POST"], [PUT, "PUT"]] as const) {
      const response = await handler(new NextRequest(`http://localhost${path(orderId)}`, { method, headers: { "content-type": "application/json", "Idempotency-Key": "k" }, body: method === "GET" ? undefined : "{}" }), { params: Promise.resolve({ id: orderId }) });
      expect(response.status, method).toBe(401);
    }
    expect(await ActivityLogModel.countDocuments({ entityId: orderId })).toBe(0);
    staff = await signInWithPermissions([AppPermission.ORDER.READ_ONE, CustomPermission.ORDER_EDIT]);
  });

  it("403 for a staff member who can read orders but lacks Order.edit — on GET, preview and save — and the order is untouched", async () => {
    const { orderId } = await placeGuestOrder(world);
    const { editable } = await open(staff, orderId);
    const body = { revision: editable.revision, draft: { ...editable.draft, lines: [{ ...editable.draft.lines[0], quantity: 3 }] } };
    const readOnly = await signInWithPermissions([AppPermission.ORDER.READ_ONE]);
    expect((await open(readOnly, orderId)).response.status).toBe(403);
    expect((await preview(readOnly, orderId, body)).status).toBe(403);
    expect((await save(readOnly, orderId, { ...body, quoteDigest: "a".repeat(64) })).status).toBe(403);
    const editOnly = await signInWithPermissions([CustomPermission.ORDER_EDIT]);
    expect((await open(editOnly, orderId)).response.status).toBe(403);
    expect(await stockOf(world.A)).toBe(8);
    expect(await ActivityLogModel.countDocuments({ entityId: orderId, action: "edit" })).toBe(0);
    expect((await OrderModel.findById(orderId).lean())!.timeline).toHaveLength(1);
    staff = await signInWithPermissions([AppPermission.ORDER.READ_ONE, CustomPermission.ORDER_EDIT]);
  });
});

describe("validation", () => {
  it("rejects malformed drafts with 400 and writes nothing", async () => {
    const { orderId } = await placeGuestOrder(world);
    const { editable } = await open(staff, orderId);
    const base = () => structuredClone(editable.draft);
    const bad: Array<[string, (draft: ReturnType<typeof base>) => void]> = [
      ["no lines", (draft) => { draft.lines = []; }],
      ["more than 100 lines", (draft) => { draft.lines = Array.from({ length: 101 }, () => ({ variantId: idOf(world.A), quantity: 1 })); }],
      ["quantity 0", (draft) => { draft.lines[0].quantity = 0; }],
      ["quantity 1000", (draft) => { draft.lines[0].quantity = 1000; }],
      ["fractional quantity", (draft) => { draft.lines[0].quantity = 1.5; }],
      ["price with 3 decimals", (draft) => { draft.lines[0].unitPrice = "10.001"; }],
      ["negative price", (draft) => { draft.lines[0].unitPrice = "-1.00"; }],
      ["price that is not a number", (draft) => { draft.lines[0].unitPrice = "ten"; }],
      ["note over 500", (draft) => { draft.lines[0].note = "x".repeat(501); }],
      ["gift message over 1000", (draft) => { draft.giftMessage = "x".repeat(1001); }],
      ["order notes over 500", (draft) => { draft.notes = "x".repeat(501); }],
      ["delivery instructions over 500", (draft) => { draft.fulfilment.deliveryInstructions = "x".repeat(501); }],
      ["bad fee override", (draft) => { draft.fulfilment.shippingFeeOverride = "1.234"; }],
      ["unknown mode", (draft) => { draft.fulfilment.mode = "TELEPORT"; }],
      ["bad email", (draft) => { draft.contact.email = "not-an-email"; }],
      ["bad phone", (draft) => { draft.contact.phone = "call me"; }],
      ["gift wrap quantity -1", (draft) => { draft.giftWrap = { quantity: -1 }; }],
      ["gift wrap fee with 3 decimals", (draft) => { draft.giftWrap = { quantity: 1, unitFeeOverride: "1.001" }; }],
      ["manual discount negative", (draft) => { draft.discount = { kind: "MANUAL", amount: "-5" }; }],
      ["manual discount without an amount", (draft) => { draft.discount = { kind: "MANUAL" }; }],
      ["promotion without a code", (draft) => { draft.discount = { kind: "PROMOTION" }; }],
      ["unknown discount kind", (draft) => { draft.discount = { kind: "FREEBIE" }; }],
      ["line id that is not an id", (draft) => { draft.lines[0].lineId = "nope"; }],
    ];
    for (const [name, mutate] of bad) {
      const draft = base();
      mutate(draft);
      expect((await preview(staff, orderId, { revision: editable.revision, draft })).status, name).toBe(400);
    }
    expect((await preview(staff, orderId, { revision: "short", draft: base() })).status).toBe(400);
    expect((await save(staff, orderId, { revision: editable.revision, draft: base() })).status).toBe(400); // no quoteDigest
    expect((await preview(staff, orderId, { revision: editable.revision })).status).toBe(400); // no draft
    expect(await ActivityLogModel.countDocuments({ entityId: orderId })).toBe(0);
  });

  it("accepts the money edge cases: 0, an integer, one and two decimals, a zero fee, an empty-string clear", async () => {
    const { orderId } = await placeGuestOrder(world);
    const { editable } = await open(staff, orderId);
    for (const price of ["0", "12", "12.5", "12.50", "0.00"]) {
      const draft = structuredClone(editable.draft);
      draft.lines[0].unitPrice = price; draft.fulfilment.shippingFeeOverride = "0.00"; draft.contact = { name: "", phone: "", email: "" }; draft.notes = "";
      expect((await preview(staff, orderId, { revision: editable.revision, draft })).status, price).toBe(200);
    }
  });
});

describe("the three handlers end to end", () => {
  it("GET opens the editor, POST quotes without writing, PUT saves; the quote's digest is what PUT needs", async () => {
    const { orderId, orderNumber } = await placeGuestOrder(world);
    const { editable } = await open(staff, orderId);
    expect(editable).toMatchObject({ orderId, orderNumber, status: "PLACED", stockAdjusts: true, modeChangeAllowed: true, current: { total: "225.00" } });
    const draft = structuredClone(editable.draft);
    draft.lines.push({ variantId: idOf(world.GIFT), quantity: 2, note: "Gift boxes" });
    draft.giftWrap = { quantity: 1 };
    const quoted = await preview(staff, orderId, { revision: editable.revision, draft });
    expect(quoted.status).toBe(200);
    const quote = await quoted.json();
    expect(quote).toMatchObject({ before: { total: "225.00" }, after: { subtotal: "290.00", total: "345.00", giftWrap: { quantity: 1, unitFee: "30.00", fee: "30.00" } }, totalChange: "120.00", warnings: [], digest: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(quote.stock.movements).toEqual([{ variantId: idOf(world.GIFT), sku: "SKU-GIFT", delta: -2 }]);
    expect(await stockOf(world.GIFT)).toBe(4);

    const saved = await save(staff, orderId, { revision: editable.revision, draft, quoteDigest: quote.digest, reason: "Customer asked" });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({ orderId, orderNumber, total: "345.00", stockAdjusted: true, payment: { paymentStatus: "AWAITING_PAYMENT", amountReceived: "0.00", refundedTotal: "0.00", remainingBalance: "345.00", overpaid: "0.00" } });
    expect(await stockOf(world.GIFT)).toBe(2);

    // The editor reopens on the new state; and a quote made against the old revision is now stale (409).
    expect((await open(staff, orderId)).editable.current).toMatchObject({ total: "345.00", giftWrap: { quantity: 1 } });
    expect((await preview(staff, orderId, { revision: editable.revision, draft })).status).toBe(409);
    expect((await save(staff, orderId, { revision: editable.revision, draft, quoteDigest: quote.digest })).status).toBe(409);
  });

  it("PUT is idempotent: the same key replays the original response without moving stock or auditing twice; the same key on a different body is refused", async () => {
    const { orderId } = await placeGuestOrder(world);
    const { editable } = await open(staff, orderId);
    const draft = structuredClone(editable.draft);
    draft.lines[0].quantity = 5;
    const quote = await (await preview(staff, orderId, { revision: editable.revision, draft })).json();
    const body = { revision: editable.revision, draft, quoteDigest: quote.digest };
    const headers = { "Idempotency-Key": "admin-edit-replay-1" };
    const first = await save(staff, orderId, body, headers);
    const second = await save(staff, orderId, body, headers);
    expect([first.status, second.status]).toEqual([200, 200]);
    expect(await second.json()).toEqual(await first.json());
    expect(await stockOf(world.A)).toBe(5);
    expect(await StockMovementModel.countDocuments({ orderId, delta: -3 })).toBe(1);
    expect(await ActivityLogModel.countDocuments({ entityId: orderId, action: "edit" })).toBe(1);
    expect((await OrderModel.findById(orderId).lean())!.timeline.filter((entry) => entry.type === "ORDER_EDITED")).toHaveLength(1);
    const other = structuredClone(body);
    other.draft.lines[0].quantity = 6;
    expect((await save(staff, orderId, other, headers)).status).toBe(422);
    // A fresh key on the already-applied revision is a stale save, not a second application.
    expect((await save(staff, orderId, body)).status).toBe(409);
    expect(await stockOf(world.A)).toBe(5);
  });

  it("two simultaneous saves of one revision: one 200, one 409, one set of effects", async () => {
    const { orderId } = await placeGuestOrder(world);
    const { editable } = await open(staff, orderId);
    const draft = structuredClone(editable.draft);
    draft.lines[0].quantity = 6;
    const quote = await (await preview(staff, orderId, { revision: editable.revision, draft })).json();
    const body = { revision: editable.revision, draft, quoteDigest: quote.digest };
    const results = await Promise.all([save(staff, orderId, body), save(staff, orderId, body)]);
    expect(results.map((response) => response.status).sort()).toEqual([200, 409]);
    expect(await stockOf(world.A)).toBe(4);
    expect(await StockMovementModel.countDocuments({ orderId, delta: -4 })).toBe(1);
    expect(await ActivityLogModel.countDocuments({ entityId: orderId, action: "edit" })).toBe(1);
    expect(Number(String((await OrderModel.findById(orderId).lean())!.total))).toBe(625);
  });

  it("insufficient stock is a 409 over HTTP and leaves nothing behind", async () => {
    const { orderId } = await placeGuestOrder(world);
    const { editable } = await open(staff, orderId);
    const draft = structuredClone(editable.draft);
    draft.lines.push({ variantId: idOf(world.B), quantity: 6 });
    expect((await preview(staff, orderId, { revision: editable.revision, draft })).status).toBe(409);
    expect(await stockOf(world.B)).toBe(5);
    expect(await ActivityLogModel.countDocuments({ entityId: orderId, action: "edit" })).toBe(0);
  });
});

describe("what the customer, the invoice and the packing slip receive over HTTP", () => {
  it("the storefront's order detail, the admin invoice and the packing slip carry the edit", async () => {
    const { orderId, orderNumber } = await placeGuestOrder(world);
    const { editable } = await open(staff, orderId);
    const draft = structuredClone(editable.draft);
    draft.lines[0].note = "Engrave: Sara";
    draft.lines.push({ variantId: idOf(world.GIFT), quantity: 1 });
    draft.giftMessage = "Happy birthday";
    draft.fulfilment.deliveryInstructions = "Gate B";
    const quote = await (await preview(staff, orderId, { revision: editable.revision, draft })).json();
    expect((await save(staff, orderId, { revision: editable.revision, draft, quoteDigest: quote.digest })).status).toBe(200);

    const shop = await SHOP_ORDER(new NextRequest(`http://localhost/api/shop/orders/${orderNumber}`, { headers: { "x-order-access-token": deriveOrderAccessToken(orderId) } }), { params: Promise.resolve({ orderNumber }) });
    expect(shop.status).toBe(200);
    const detail = await shop.json();
    expect(detail).toMatchObject({ giftMessage: "Happy birthday", fulfilment: { deliveryInstructions: "Gate B" }, total: "270", status: "PLACED" });
    expect(detail.lines).toEqual([
      expect.objectContaining({ sku: "SKU-A", note: "Engrave: Sara", imageUrl: "https://img.test/SKU-A.jpg", quantity: 2 }),
      expect.objectContaining({ sku: "SKU-GIFT", imageUrl: "https://img.test/SKU-GIFT.jpg", quantity: 1 }),
    ]);
    expect(detail.lines[1]).not.toHaveProperty("note");
    expect(detail.timeline.at(-1)).toEqual({ type: "ORDER_EDITED", at: expect.any(String) });
    // Staff-only facts never reach the customer.
    expect(JSON.stringify(detail)).not.toMatch(/ADMIN_EDITOR|manualDiscount|reason/);

    const invoice = await (await staff.call(INVOICE, `/api/admin/orders/${orderId}/invoice`, { params: { id: orderId } })).json();
    expect(invoice.lines.map((line: { sku: string; note?: string }) => [line.sku, line.note])).toEqual([["SKU-A", "Engrave: Sara"], ["SKU-GIFT", undefined]]);
    expect(invoice.total).toBe("270");
    const slip = await (await staff.call(PACKING_SLIP, `/api/admin/orders/${orderId}/packing-slip`, { params: { id: orderId } })).json();
    expect(slip).toMatchObject({ giftMessage: "Happy birthday", deliveryInstructions: "Gate B", lines: [expect.objectContaining({ note: "Engrave: Sara", imageUrl: "https://img.test/SKU-A.jpg" }), expect.objectContaining({ sku: "SKU-GIFT" })] });
  });
});

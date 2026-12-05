import mongoose from "mongoose";
import { NextRequest } from "next/server";
import { toMoney } from "@kira-joo/toolkit-common";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { connectToDatabase } from "src/server/core/db/connect";
import { OrderModel } from "src/server/commerce/order.schema";
import { PaymentProofModel } from "src/server/commerce/payment-proof.schema";
import { IdempotencyRecordModel } from "src/server/commerce/idempotency-record.schema";
import { PaymentSettingsModel } from "src/server/fulfilment/payment-settings.schema";
import { requiredDeposit } from "src/server/engines/payment-policy/payment-policy";
import { AppPermission, CustomPermission } from "src/common/authorization/authorization-registry";
import { removeHarnessStaff, signInAsOwner, signInWithPermissions, type AdminCaller, type RouteHandler } from "../test-support/admin-route-harness";

/**
 * The deposit-policy surface, through the real routes: verify / reject bodies, the payment-settings invariants, the
 * storefront's method list, the admin order detail, the payments queue and the list filter. Plus the negative cases —
 * permission is enforced, and an unsafe configuration is refused with field errors and writes nothing.
 */
vi.mock("next/headers", async () => {
  const { harnessCookieJar } = await import("../test-support/admin-route-harness");
  return { cookies: async () => ({ set: () => undefined, get: (name: string) => (harnessCookieJar.has(name) ? { name, value: harnessCookieJar.get(name)! } : undefined) }) };
});
vi.mock("src/server/core/assets/asset-providers", () => ({ privateAssets: () => ({ signedUrl: (asset: { publicId: string }) => `https://signed.example/${asset.publicId}` }) }));

process.env.MONGODB_URI ??= "mongodb://localhost:27020/store-platform-staff-test?replicaSet=rs0&directConnection=true";
process.env.MONGODB_DB ??= "store-platform-staff-test";
process.env.STAFF_JWT_SECRET ??= "test-staff-secret-at-least-32-characters-long";

const putVerify = (await import("./[id]/payment/verify/route")).PUT as RouteHandler;
const putReject = (await import("./[id]/payment/reject/route")).PUT as RouteHandler;
const getDetail = (await import("./[id]/route")).GET as RouteHandler;
const getList = (await import("./route")).GET as RouteHandler;
const getBoard = (await import("./board/route")).GET as RouteHandler;
const getQueue = (await import("../payments/queue/route")).GET as RouteHandler;
const getSettings = (await import("../payment-settings/route")).GET as RouteHandler;
const putSettings = (await import("../payment-settings/route")).PUT as RouteHandler;
const getStorefrontMethods = (await import("../../storefront/payment-methods/route")).GET as unknown as RouteHandler;

const asNumber = (value: unknown) => Number(String(value));

type PaymentStatus = "NOT_REQUIRED" | "AWAITING_PAYMENT" | "SUBMITTED" | "PARTIALLY_PAID" | "VERIFIED" | "REJECTED" | "REFUNDED";

async function seedOrder(options: { stamped?: boolean; paymentStatus?: PaymentStatus; received?: string; total?: string } = {}) {
  const total = options.total ?? "200.00";
  const stamped = options.stamped ?? true;
  return OrderModel.create({
    orderNumber: `ORD-${new mongoose.Types.ObjectId().toString().toUpperCase()}`,
    idempotencyKey: `k-${new mongoose.Types.ObjectId()}`,
    guestPhone: "+201000000000",
    status: "PLACED",
    placedAt: new Date(),
    subtotal: toMoney(total),
    total: toMoney(total),
    fulfilment: { mode: "PICKUP", fee: toMoney("0.00") },
    payment: {
      method: stamped ? "INSTAPAY" : "WALLET_TRANSFER",
      status: options.paymentStatus ?? "SUBMITTED",
      destinationSnapshot: { number: "01000000000" },
      ...(stamped ? { policy: "DEPOSIT_50_V1", depositRequired: requiredDeposit(toMoney(total)), amountReceived: toMoney(options.received ?? "0") } : {}),
    },
    timeline: [{ type: "ORDER_PLACED", at: new Date(), actorType: "CUSTOMER" }],
  });
}

async function seedProof(orderId: mongoose.Types.ObjectId, claimed?: string, status: "SUBMITTED" | "VERIFIED" | "REJECTED" = "SUBMITTED", verified?: string) {
  return PaymentProofModel.create({
    orderId,
    submittedAt: new Date(Date.now() + (await PaymentProofModel.countDocuments({ orderId })) * 1000),
    asset: { publicId: "payment-proofs/x", format: "jpg", bytes: 100, mimeType: "image/jpeg", filename: "x.jpg" },
    status,
    ...(claimed ? { amountClaimed: toMoney(claimed) } : {}),
    ...(verified ? { amountVerified: toMoney(verified) } : {}),
  });
}

let owner: AdminCaller;
const call = (handler: RouteHandler, path: string, init?: Parameters<AdminCaller["call"]>[2]) => owner.call(handler, path, init);
const wipe = () => Promise.all([OrderModel.deleteMany({}), PaymentProofModel.deleteMany({}), IdempotencyRecordModel.deleteMany({}), PaymentSettingsModel.deleteMany({})]);

beforeAll(async () => {
  await connectToDatabase();
});
afterAll(async () => {
  await Promise.all([wipe(), removeHarnessStaff()]);
  await mongoose.disconnect();
});
beforeEach(async () => {
  await wipe();
  owner = await signInAsOwner();
});

describe("PUT /api/admin/orders/:id/payment/verify", () => {
  it("a deposit-policy order is verified with { proofId, amount }, answering the order with its deposit position", async () => {
    const order = await seedOrder();
    const proof = await seedProof(order._id, "150");
    const id = order._id.toString();

    const response = await call(putVerify, `/api/admin/orders/${id}/payment/verify`, { method: "PUT", params: { id }, body: { proofId: proof._id.toString(), amount: "100" } });

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.payment).toMatchObject({ status: "PARTIALLY_PAID" });
    expect(asNumber(body.payment.amountReceived)).toBe(100);
  });

  it("rejects a stamped verification without proofId or amount with a 400 naming the field, writing nothing", async () => {
    const order = await seedOrder();
    const proof = await seedProof(order._id, "150");
    const id = order._id.toString();

    for (const [body, field] of [
      [{}, "proofId"],
      [{ amount: "100" }, "proofId"],
      [{ proofId: proof._id.toString() }, "amount"],
      [{ proofId: proof._id.toString(), amount: "0" }, "amount"],
      [{ proofId: proof._id.toString(), amount: "200.01" }, "amount"],
      [{ proofId: proof._id.toString(), amount: "12.345" }, "amount"],
      [{ proofId: "nope", amount: "100" }, "proofId"],
      [{ proofId: proof._id.toString(), amount: 100 }, "amount"],
    ] as Array<[Record<string, unknown>, string]>) {
      const response = await call(putVerify, `/api/admin/orders/${id}/payment/verify`, { method: "PUT", params: { id }, body });
      expect(response.status, JSON.stringify(body)).toBe(400);
      expect(JSON.stringify(await response.json())).toContain(field);
    }
    expect((await PaymentProofModel.findById(proof._id).lean())?.status).toBe("SUBMITTED");
    expect(asNumber((await OrderModel.findById(id).lean())?.payment.amountReceived)).toBe(0);
  });

  it("a replay with the same Idempotency-Key counts once; the same key with another amount is refused", async () => {
    const order = await seedOrder();
    const proof = await seedProof(order._id, "150");
    const id = order._id.toString();
    const headers = { "Idempotency-Key": crypto.randomUUID() };
    const body = { proofId: proof._id.toString(), amount: "100" };

    const first = await call(putVerify, `/api/admin/orders/${id}/payment/verify`, { method: "PUT", params: { id }, body, headers });
    const replay = await call(putVerify, `/api/admin/orders/${id}/payment/verify`, { method: "PUT", params: { id }, body, headers });
    const other = await call(putVerify, `/api/admin/orders/${id}/payment/verify`, { method: "PUT", params: { id }, body: { ...body, amount: "50" }, headers });

    expect(first.status).toBe(200);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual(await first.json());
    expect(other.status).toBeGreaterThanOrEqual(400);
    const after = await OrderModel.findById(id).lean();
    expect(asNumber(after?.payment.amountReceived)).toBe(100);
    expect(after?.timeline.filter((entry) => entry.type === "PAYMENT_VERIFIED")).toHaveLength(1);
  });

  it("a second request with a NEW key for the same receipt is a 409 and does not count again", async () => {
    const order = await seedOrder();
    const proof = await seedProof(order._id, "150");
    const id = order._id.toString();
    const body = { proofId: proof._id.toString(), amount: "100" };
    await call(putVerify, `/api/admin/orders/${id}/payment/verify`, { method: "PUT", params: { id }, body });

    const again = await call(putVerify, `/api/admin/orders/${id}/payment/verify`, { method: "PUT", params: { id }, body });

    expect(again.status).toBe(409);
    expect(asNumber((await OrderModel.findById(id).lean())?.payment.amountReceived)).toBe(100);
  });

  it("LEGACY: an unstamped order is verified with an empty body — and with no body at all — exactly as before", async () => {
    for (const body of [{}, undefined]) {
      const order = await seedOrder({ stamped: false });
      await seedProof(order._id);
      const id = order._id.toString();
      const response = await call(putVerify, `/api/admin/orders/${id}/payment/verify`, { method: "PUT", params: { id }, body });
      expect(response.status, `body ${JSON.stringify(body)}`).toBe(200);
      const after = await OrderModel.findById(id).lean();
      expect(after?.payment.status).toBe("VERIFIED");
      expect(after?.payment.amountReceived).toBeUndefined();
    }
  });

  it("is refused (403) without Payment.verify — the order and receipt are untouched", async () => {
    const order = await seedOrder();
    const proof = await seedProof(order._id, "150");
    const id = order._id.toString();
    const clerk = await signInWithPermissions([AppPermission.ORDER.READ, AppPermission.ORDER.READ_ONE, CustomPermission.PAYMENT_REJECT]);

    const response = await clerk.call(putVerify, `/api/admin/orders/${id}/payment/verify`, { method: "PUT", params: { id }, body: { proofId: proof._id.toString(), amount: "100" } });

    expect(response.status).toBe(403);
    expect((await PaymentProofModel.findById(proof._id).lean())?.status).toBe("SUBMITTED");
    expect(asNumber((await OrderModel.findById(id).lean())?.payment.amountReceived)).toBe(0);
  });
});

describe("PUT /api/admin/orders/:id/payment/reject", () => {
  it("rejects the named receipt and keeps the money already received", async () => {
    const order = await seedOrder({ paymentStatus: "SUBMITTED", received: "100" });
    await seedProof(order._id, "100", "VERIFIED", "100");
    const pending = await seedProof(order._id, "50");
    const id = order._id.toString();

    const response = await call(putReject, `/api/admin/orders/${id}/payment/reject`, { method: "PUT", params: { id }, body: { reason: "Wrong account", proofId: pending._id.toString() } });

    expect(response.status).toBe(200);
    const after = await OrderModel.findById(id).lean();
    expect(after?.payment.status).toBe("PARTIALLY_PAID");
    expect(asNumber(after?.payment.amountReceived)).toBe(100);
  });

  it("defaults to the single pending receipt, and still needs a reason", async () => {
    const order = await seedOrder();
    await seedProof(order._id, "50");
    const id = order._id.toString();
    expect((await call(putReject, `/api/admin/orders/${id}/payment/reject`, { method: "PUT", params: { id }, body: {} })).status).toBe(400);
    expect((await call(putReject, `/api/admin/orders/${id}/payment/reject`, { method: "PUT", params: { id }, body: { reason: "Blurry" } })).status).toBe(200);
    expect((await OrderModel.findById(id).lean())?.payment.status).toBe("REJECTED");
  });
});

describe("PUT /api/admin/payment-settings — enforced invariants", () => {
  const row = (overrides: Record<string, unknown> = {}) => ({ method: "INSTAPAY", enabled: true, order: 0, requiresProof: true, requiresProviderIntegration: false, destination: { number: "01000000000" }, ...overrides });
  const put = (methods: unknown[], caller: AdminCaller = owner) => caller.call(putSettings, "/api/admin/payment-settings", { method: "PUT", body: { methods } });
  const stored = async () => (await PaymentSettingsModel.findOne({}).lean())?.methods ?? [];

  it("accepts a well-formed INSTAPAY and VODAFONE_CASH, and a DISABLED legacy COD row, preserving every row", async () => {
    const response = await put([row(), row({ method: "VODAFONE_CASH", order: 1, destination: { handle: "01012345678" } }), { method: "COD", enabled: false, order: 2, requiresProof: false }]);
    expect(response.status).toBe(200);
    expect((await stored()).map((entry) => [entry.method, entry.enabled])).toEqual([["INSTAPAY", true], ["VODAFONE_CASH", true], ["COD", false]]);
  });

  it.each([
    ["COD enabled", [row({ method: "COD" })], "methods.0.enabled"],
    ["an unknown key enabled", [row({ method: "WALLET_TRANSFER" })], "methods.0.enabled"],
    ["an accepted method without proof", [row({ requiresProof: false })], "methods.0.requiresProof"],
    ["an accepted method with requiresProof omitted", [row({ requiresProof: undefined })], "methods.0.requiresProof"],
    ["a provider-integrated method", [row({ requiresProviderIntegration: true })], "methods.0.requiresProviderIntegration"],
    ["no destination", [row({ destination: undefined })], "methods.0.destination"],
    ["a blank destination", [row({ destination: { number: " ", handle: "" } })], "methods.0.destination"],
    ["the second row unsafe", [row(), row({ method: "VODAFONE_CASH", destination: {} })], "methods.1.destination"],
  ])("refuses %s with a 400 naming %s, writing nothing", async (_label, methods, field) => {
    await PaymentSettingsModel.create({ methods: [{ method: "INSTAPAY", enabled: true, order: 0, requiresProof: true, destination: { number: "1" } }] });
    const response = await put(methods);
    expect(response.status).toBe(400);
    expect(JSON.stringify(await response.json())).toContain(field);
    expect((await stored()).map((entry) => entry.destination?.number)).toEqual(["1"]); // the old document is intact
  });

  it("treats a row with no `enabled` as OFF (so it passes with no destination, and is stored disabled)", async () => {
    const response = await put([{ method: "COD", order: 0, requiresProof: false }, { method: "INSTAPAY", order: 1, requiresProof: true }]);
    expect(response.status).toBe(200);
    expect((await stored()).map((entry) => [entry.method, entry.enabled])).toEqual([["COD", false], ["INSTAPAY", false]]);
  });

  it("never deletes a row the server was not told to drop — a legacy COD row sent back is kept as it was", async () => {
    await put([row(), { method: "COD", enabled: false, order: 1, requiresProof: false, instructions: { en: "Pay on delivery", ar: "ادفع عند الاستلام" } }]);
    const cod = (await stored()).find((entry) => entry.method === "COD");
    expect(cod?.instructions?.en).toBe("Pay on delivery");
  });

  it("is refused (403) without PaymentSettings.update", async () => {
    const clerk = await signInWithPermissions([AppPermission.PAYMENT_SETTINGS.READ]);
    const response = await put([row()], clerk);
    expect(response.status).toBe(403);
    expect(await PaymentSettingsModel.countDocuments({})).toBe(0);
    expect((await clerk.call(getSettings, "/api/admin/payment-settings")).status).toBe(200);
  });
});

describe("GET /api/storefront/payment-methods", () => {
  it("offers only the methods placement would accept", async () => {
    await PaymentSettingsModel.create({
      methods: [
        { method: "INSTAPAY", enabled: true, order: 0, requiresProof: true, destination: { number: "1" } },
        { method: "COD", enabled: true, order: 1, requiresProof: false },
        { method: "VODAFONE_CASH", enabled: true, order: 2, requiresProof: false, destination: { number: "2" } },
      ],
    });
    const response = await getStorefrontMethods(new NextRequest("http://localhost/api/storefront/payment-methods"), { params: Promise.resolve({}) });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.map((entry: { method: string }) => entry.method)).toEqual(["INSTAPAY"]);
  });
});

describe("GET /api/admin/orders/:id — the payment block", () => {
  it("a deposit-policy order carries the deposit fields and every proof with its id, amounts and reviewer", async () => {
    const order = await seedOrder({ paymentStatus: "PARTIALLY_PAID", received: "100" });
    const reviewer = new mongoose.Types.ObjectId();
    const verified = await seedProof(order._id, "120", "VERIFIED", "100");
    await PaymentProofModel.updateOne({ _id: verified._id }, { $set: { reviewedBy: reviewer, reviewedAt: new Date() } });
    const rejected = await seedProof(order._id, "50", "REJECTED");
    const id = order._id.toString();

    const body = await (await call(getDetail, `/api/admin/orders/${id}`, { params: { id } })).json();

    expect(body.payment).toMatchObject({
      method: "INSTAPAY", status: "PARTIALLY_PAID", policy: "DEPOSIT_50_V1",
      depositRequired: "100.00", amountReceived: "100.00", depositOutstanding: "0.00", remainingBalance: "100.00", overpaid: "0.00", depositMet: true,
    });
    expect(body.payment.proofs).toHaveLength(2);
    expect(body.payment.proofs[0]).toMatchObject({ proofId: verified._id.toString(), status: "VERIFIED", amountClaimed: "120.00", amountVerified: "100.00", reviewedBy: reviewer.toString() });
    expect(body.payment.proofs[1]).toMatchObject({ proofId: rejected._id.toString(), status: "REJECTED", amountClaimed: "50.00" });
    expect(JSON.stringify(body.payment.proofs)).not.toContain("signed.example"); // no receipt link in the payment block
    // The receipt links stay in `paymentProofs`, behind Payment.verify, now with the amounts.
    expect(body.paymentProofs.find((proof: { proofId: string }) => proof.proofId === verified._id.toString())).toMatchObject({ amountClaimed: "120", amountVerified: "100" });
  });

  it("a caller without Payment.verify still sees the deposit position and proof rows, but never a receipt link", async () => {
    const order = await seedOrder({ paymentStatus: "SUBMITTED" });
    await seedProof(order._id, "120");
    const id = order._id.toString();
    const clerk = await signInWithPermissions([AppPermission.ORDER.READ_ONE]);
    const body = await (await clerk.call(getDetail, `/api/admin/orders/${id}`, { params: { id } })).json();
    expect(body.payment.depositRequired).toBe("100.00");
    expect(body.payment.proofs).toHaveLength(1);
    expect(body.paymentProofs).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain("signed.example");
  });

  it("LEGACY: the payment block is exactly the stored one — no policy keys, no proofs", async () => {
    const order = await seedOrder({ stamped: false, paymentStatus: "VERIFIED" });
    const id = order._id.toString();
    const body = await (await call(getDetail, `/api/admin/orders/${id}`, { params: { id } })).json();
    expect(Object.keys(body.payment).sort()).toEqual(["destinationSnapshot", "method", "status"]);
  });
});

describe("GET /api/admin/payments/queue", () => {
  it("a stamped order carries the pending receipt (id, claim, time) and the deposit position; a legacy one carries neither", async () => {
    const stamped = await seedOrder({ paymentStatus: "SUBMITTED", received: "0" });
    const proof = await seedProof(stamped._id, "100");
    const legacy = await seedOrder({ stamped: false, paymentStatus: "SUBMITTED" });
    await seedProof(legacy._id);

    const body = await (await call(getQueue, "/api/admin/payments/queue")).json();

    const stampedItem = body.data.find((item: { orderId: string }) => item.orderId === stamped._id.toString());
    expect(stampedItem).toMatchObject({
      pendingProof: { proofId: proof._id.toString(), amountClaimed: "100.00" },
      proof: { proofId: proof._id.toString() },
      policy: "DEPOSIT_50_V1", depositRequired: "100.00", amountReceived: "0.00", depositOutstanding: "100.00", remainingBalance: "200.00",
    });
    expect(stampedItem.pendingProof.submittedAt).toEqual(expect.any(String));
    const legacyItem = body.data.find((item: { orderId: string }) => item.orderId === legacy._id.toString());
    expect(legacyItem.policy).toBeUndefined();
    expect(legacyItem.depositRequired).toBeUndefined();
    expect(legacyItem.pendingProof.amountClaimed).toBeUndefined();
  });
});

describe("GET /api/admin/orders — payment status filter", () => {
  it("accepts PARTIALLY_PAID", async () => {
    const partial = await seedOrder({ paymentStatus: "PARTIALLY_PAID", received: "100" });
    await seedOrder({ paymentStatus: "SUBMITTED" });
    const response = await call(getList, "/api/admin/orders?paymentStatus=PARTIALLY_PAID");
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.data.map((item: { _id: string }) => item._id)).toEqual([partial._id.toString()]);
    expect(body.data[0].paymentStatus).toBe("PARTIALLY_PAID");
    expect((await call(getList, "/api/admin/orders?paymentStatus=NOPE")).status).toBe(400);
  });
});

describe("GET /api/admin/orders/board — the card's deposit gate", () => {
  it("a stamped card says whether its deposit is verified; a legacy card carries no depositPolicy", async () => {
    const unmet = await seedOrder({ paymentStatus: "PARTIALLY_PAID", received: "50" }); // deposit 100
    const met = await seedOrder({ paymentStatus: "PARTIALLY_PAID", received: "100" });
    const legacy = await seedOrder({ stamped: false, paymentStatus: "VERIFIED" });

    const body = await (await call(getBoard, "/api/admin/orders/board")).json();

    const cards = body.columns.flatMap((column: { orders: Array<{ _id: string }> }) => column.orders);
    const card = (order: { _id: mongoose.Types.ObjectId }) => cards.find((entry: { _id: string }) => entry._id === order._id.toString());
    expect(card(unmet).depositPolicy).toEqual({ depositMet: false });
    expect(card(met).depositPolicy).toEqual({ depositMet: true });
    expect(card(legacy).depositPolicy).toBeUndefined();
    expect(card(met).paymentStatus).toBe("PARTIALLY_PAID");
  });
});

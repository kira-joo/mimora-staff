// Production loads this once in src/instrumentation.ts; a test file has no instrumentation hook.
import "reflect-metadata";
import mongoose from "mongoose";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AppPermission, CustomPermission } from "src/common/authorization/authorization-registry";
import { ActivityLogModel } from "src/server/core/activity-log.schema";
import { connectToDatabase } from "src/server/core/db/connect";
import { linesOf, placeGuestOrder, seedWorld, stockOf, wipe, type World } from "src/server/admin/orders/admin-edit/admin-edit-fixtures";
import { removeHarnessStaff, signInWithPermissions, type AdminCaller, type RouteHandler } from "../../../test-support/admin-route-harness";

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


const customLine = (overrides: Record<string, unknown> = {}) => ({ kind: "CUSTOM", name: { ar: "بطاقة هدية", en: "Gift card" }, unitPrice: "100.00", quantity: 1, ...overrides });

describe("custom items over the wire", () => {
  it("403 for a staff member without Order.edit adding a custom item; nothing is written", async () => {
    const { orderId } = await placeGuestOrder(world);
    const { editable } = await open(staff, orderId);
    const body = { revision: editable.revision, draft: { ...editable.draft, lines: [...editable.draft.lines, customLine()] } };
    const readOnly = await signInWithPermissions([AppPermission.ORDER.READ_ONE]);
    expect((await preview(readOnly, orderId, body)).status).toBe(403);
    expect((await save(readOnly, orderId, { ...body, quoteDigest: "a".repeat(64) })).status).toBe(403);
    expect((await linesOf(orderId)).filter((line) => line.kind === "CUSTOM")).toHaveLength(0);
    expect(await ActivityLogModel.countDocuments({ entityId: orderId, action: "edit" })).toBe(0);
    staff = await signInWithPermissions([AppPermission.ORDER.READ_ONE, CustomPermission.ORDER_EDIT]);
  });

  it("rejects malformed custom lines with 400 and writes nothing", async () => {
    const { orderId } = await placeGuestOrder(world);
    const { editable } = await open(staff, orderId);
    const bad: Array<[string, unknown]> = [
      ["missing name", customLine({ name: undefined })],
      ["empty name object", customLine({ name: {} })],
      ["blank names", customLine({ name: { ar: "  ", en: "" } })],
      ["name over 200", customLine({ name: { en: "x".repeat(201) } })],
      ["missing price", customLine({ unitPrice: undefined })],
      ["bad price", customLine({ unitPrice: "10.001" })],
      ["negative price", customLine({ unitPrice: "-1" })],
      ["quantity 0", customLine({ quantity: 0 })],
      ["quantity 1000", customLine({ quantity: 1000 })],
      ["custom with a variantId", customLine({ variantId: idOf(world.A) })],
      ["description over 500", customLine({ description: "x".repeat(501) })],
      ["note over 500", customLine({ note: "x".repeat(501) })],
      ["image not an object", customLine({ image: "https://shop.example.org/a.png" })],
      ["image without a url", customLine({ image: {} })],
      ["image over http", customLine({ image: { url: "http://shop.example.org/a.png" } })],
      ["image as inline data", customLine({ image: { url: "data:image/png;base64,AAAA" } })],
      ["image as a script", customLine({ image: { url: "javascript:alert(1)" } })],
      ["image over 2048", customLine({ image: { url: `https://shop.example.org/${"a".repeat(2048)}` } })],
      ["an id from another folder", customLine({ image: { url: "https://res.example/mimora/store/products/a.png", publicId: "mimora/store/products/a" } })],
      ["an id that is not the url's", customLine({ image: { url: "https://res.example/mimora/store/order-items/a.png", publicId: "mimora/store/order-items/b" } })],
      ["unknown kind", customLine({ kind: "GIFT" })],
      ["catalog without a variantId", { quantity: 1 }],
    ];
    for (const [name, line] of bad) {
      const draft = { ...structuredClone(editable.draft), lines: [editable.draft.lines[0], line] };
      expect((await preview(staff, orderId, { revision: editable.revision, draft })).status, name).toBe(400);
    }
    expect(await ActivityLogModel.countDocuments({ entityId: orderId })).toBe(0);
  });

  it("409 when a custom line's lineId names a catalog line (and the reverse); 200 for a price of 0.00", async () => {
    const { orderId } = await placeGuestOrder(world);
    const { editable } = await open(staff, orderId);
    const catalog = editable.draft.lines[0];
    const draftWith = (lines: unknown[]) => ({ ...structuredClone(editable.draft), lines });
    expect((await preview(staff, orderId, { revision: editable.revision, draft: draftWith([customLine({ lineId: catalog.lineId })]) })).status).toBe(409);
    expect((await preview(staff, orderId, { revision: editable.revision, draft: draftWith([catalog, customLine({ unitPrice: "0.00" })]) })).status).toBe(200);
  });

  it("saves an image link and an uploaded image end to end, and null removes one", async () => {
    const { orderId } = await placeGuestOrder(world);
    const link = { url: "https://shop.example.org/a.png?w=600" };
    const uploaded = { url: "https://res.example/v1/mimora/store/order-items/a.png", publicId: "mimora/store/order-items/a" };
    const run = async (change: (lines: Array<Record<string, unknown>>) => unknown[], key: string) => {
      const { editable } = await open(staff, orderId);
      const draft = { ...editable.draft, lines: change(editable.draft.lines) };
      const quote = await (await preview(staff, orderId, { revision: editable.revision, draft })).json();
      expect((await save(staff, orderId, { revision: editable.revision, draft, quoteDigest: quote.digest }, { "Idempotency-Key": key })).status).toBe(200);
      return (await open(staff, orderId)).editable.draft.lines.slice(1).map((line: { image?: unknown }) => line.image);
    };
    expect(await run((lines) => [...lines, customLine({ image: link }), customLine({ image: uploaded })], "image-1")).toEqual([link, uploaded]);
    expect(await run(([catalog, first, second]) => [catalog, { ...first, image: null }, second], "image-2")).toEqual([undefined, uploaded]);
  });

  it("accepts '' for description and note (clears them) and an absent kind as a catalog line, end to end", async () => {
    const { orderId } = await placeGuestOrder(world);
    let { editable } = await open(staff, orderId);
    const run = async (lines: unknown[], headers: string) => {
      const draft = { ...structuredClone(editable.draft), lines };
      const quote = await (await preview(staff, orderId, { revision: editable.revision, draft })).json();
      const response = await save(staff, orderId, { revision: editable.revision, draft, quoteDigest: quote.digest }, { "Idempotency-Key": headers });
      expect(response.status).toBe(200);
      editable = (await open(staff, orderId)).editable;
    };
    const catalog = { lineId: editable.draft.lines[0].lineId, variantId: idOf(world.A), quantity: 2 }; // no kind, no price, no note
    await run([catalog, customLine({ description: "Digital", note: "Email it" })], "custom-1");
    expect(editable.draft.lines[1]).toMatchObject({ kind: "CUSTOM", description: "Digital", note: "Email it" });
    const customId = editable.draft.lines[1].lineId;
    await run([catalog, customLine({ lineId: customId, description: "", note: "" })], "custom-2");
    const stored = (await linesOf(orderId)).find((line) => line.kind === "CUSTOM")!;
    expect(stored.variantDescription).toBe("");
    expect(stored.note).toBeUndefined();
    expect(editable.draft.lines[1].description).toBeUndefined();
    expect(editable.draft.lines[1].note).toBeUndefined();
    expect(await stockOf(world.A)).toBe(8);
  });
});

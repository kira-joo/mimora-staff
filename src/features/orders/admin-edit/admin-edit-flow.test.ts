import { describe, expect, it, vi } from "vitest";
import type { AdminEditResult } from "src/api/order-admin-edit.endpoints";
import { classifyEditFailure, fieldPath, runPreview, runSave, savedMessage, type EditTransport } from "./admin-edit-flow";
import { editable, quote } from "./admin-edit-fixtures";
import { editorDraftFromEditable, toRequestDraft } from "./admin-edit-model";

const order = editable();
const draft = toRequestDraft(editorDraftFromEditable(order), order.options);
const refused = (statusCode: number | undefined, message: string, extra: object = {}) => Object.assign(new Error(message), { statusCode, message, ...extra });
const result: AdminEditResult = { orderId: order.orderId, orderNumber: order.orderNumber, total: "390.00", stockAdjusted: true };

function transport(overrides: Partial<EditTransport> = {}): EditTransport & { preview: ReturnType<typeof vi.fn>; save: ReturnType<typeof vi.fn> } {
  return { preview: vi.fn().mockResolvedValue(quote()), save: vi.fn().mockResolvedValue(result), ...overrides } as never;
}

describe("preview", () => {
  it("sends the revision the draft was built on and the draft, and returns the server's quote", async () => {
    const t = transport();
    const outcome = await runPreview(t, { revision: order.revision, draft });
    expect(t.preview).toHaveBeenCalledWith({ revision: order.revision, draft });
    expect(outcome).toEqual({ ok: true, quote: quote() });
  });

  it("turns a refusal into a classified failure instead of throwing", async () => {
    const t = transport({ preview: vi.fn().mockRejectedValue(refused(409, "This order changed since you opened it. Reload and try again.")) });
    const outcome = await runPreview(t, { revision: order.revision, draft });
    expect(outcome).toMatchObject({ ok: false, failure: { kind: "stale" } });
  });
});

describe("save", () => {
  it("sends revision + draft + the reviewed quote's digest + reason, with the Idempotency-Key header", async () => {
    const t = transport();
    const outcome = await runSave(t, { revision: order.revision, draft, quote: quote(), reason: "customer asked", idempotencyKey: "key-1" });
    expect(outcome).toEqual({ ok: true, result });
    expect(t.save).toHaveBeenCalledTimes(1);
    const [body, headers] = t.save.mock.calls[0];
    expect(body).toEqual({ revision: order.revision, draft, quoteDigest: "b".repeat(64), reason: "customer asked" });
    expect(headers).toEqual({ "Idempotency-Key": "key-1" });
  });

  it("omits the reason when there is none", async () => {
    const t = transport();
    await runSave(t, { revision: order.revision, draft, quote: quote(), idempotencyKey: "key-2" });
    expect(t.save.mock.calls[0][0]).not.toHaveProperty("reason");
  });

  it("a retry of the same save carries the same key (the caller owns it), so a lost response cannot double-apply", async () => {
    const t = transport({ save: vi.fn().mockRejectedValueOnce(refused(undefined, "Network Error")).mockResolvedValueOnce(result) });
    const input = { revision: order.revision, draft, quote: quote(), idempotencyKey: "same-key" };
    expect(await runSave(t, input)).toMatchObject({ ok: false, failure: { kind: "network" } });
    expect(await runSave(t, input)).toMatchObject({ ok: true });
    expect(t.save.mock.calls.map(([, headers]) => headers["Idempotency-Key"])).toEqual(["same-key", "same-key"]);
  });
});

describe("classifying a refusal", () => {
  it("409 'This order changed…' is a stale revision: reload", () => {
    expect(classifyEditFailure(refused(409, "This order changed while you were editing."))).toMatchObject({ kind: "stale" });
  });

  it("409 'Preview again…' is a digest mismatch: re-preview", () => {
    expect(classifyEditFailure(refused(409, "The totals changed. Preview again before saving."))).toMatchObject({ kind: "digest" });
  });

  it("any other 409 (insufficient stock, unknown code) keeps the server's message as a plain conflict", () => {
    const failure = classifyEditFailure(refused(409, "Insufficient stock for LIN-BLU-M"));
    expect(failure).toMatchObject({ kind: "conflict", message: "Insufficient stock for LIN-BLU-M" });
  });

  it("400/422 maps server messages to form fields, whatever the nesting prefix", () => {
    const failure = classifyEditFailure(refused(422, "Validation failed", { validationErrors: [
      { field: "draft.lines.0.quantity", message: "must not be greater than 999", messages: ["must not be greater than 999"] },
      { field: "draft.fulfilment.address.city", message: "city should not be empty" },
      { field: "draft.fulfilment.shippingFeeOverride", message: "shippingFeeOverride must be a decimal amount" },
      { field: "draft.giftWrap.unitFeeOverride", message: "unitFeeOverride must be a decimal amount" },
      { field: "reason", message: "reason must be shorter than or equal to 500 characters" },
    ] }));
    expect(failure.kind).toBe("validation");
    expect(failure.fieldErrors).toEqual({
      "lines.0.quantity": "must not be greater than 999",
      "address.city": "city should not be empty",
      shippingFee: "shippingFeeOverride must be a decimal amount",
      "giftWrap.unitFee": "unitFeeOverride must be a decimal amount",
      reason: "reason must be shorter than or equal to 500 characters",
    });
    expect(failure.message).toMatch(/5/);
    expect(fieldPath("body.draft.lines.1.note")).toBe("lines.1.note");
    expect(fieldPath("draft.fulfilment.customZone")).toBe("customZone");
  });

  it("403 is forbidden, a transport error with no status is a network failure that says nothing was saved", () => {
    expect(classifyEditFailure(refused(403, "Forbidden"))).toMatchObject({ kind: "forbidden" });
    expect(classifyEditFailure(refused(undefined, "Network Error"))).toMatchObject({ kind: "network", message: expect.stringMatching(/nothing was saved/i) });
  });

  it("a 500 is 'other' and surfaces the server message", () => {
    expect(classifyEditFailure(refused(500, "Boom"))).toMatchObject({ kind: "other", message: "Boom" });
  });
});

describe("saved message", () => {
  it("says stock was not adjusted for a status that holds none", () => {
    expect(savedMessage("ORD-1", false)).toMatch(/stock was not adjusted/i);
    expect(savedMessage("ORD-1", true)).toBe("Order ORD-1 updated.");
  });
});

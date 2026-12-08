import { describe, expect, it } from "vitest";
import type { OrderEditQuote } from "src/api/order-edit.endpoints";
import { editPaymentView, stockWillNotMove } from "./edit-order-deposit";

type Block = NonNullable<OrderEditQuote["payment"]>["before"];

const block = (o: Partial<Block>): Block => ({
  paymentStatus: "PARTIALLY_PAID", amountReceived: "105.00", remainingBalance: "105.00", overpaid: "0.00", ...o,
});

describe("editPaymentView", () => {
  it("is undefined for a legacy order (the quote carries no payment block)", () => {
    expect(editPaymentView(undefined)).toBeUndefined();
  });

  it("shows the unchanged amount received and what is now outstanding — and no deposit figure", () => {
    const view = editPaymentView({ before: block({}), after: block({ remainingBalance: "165.00" }) })!;
    expect(view).toMatchObject({ amountReceived: "105.00", remainingBalance: "165.00", hasOverpaid: false, statusChanged: false });
    expect(Object.keys(view).join(" ")).not.toMatch(/deposit/i);
  });

  it("flags a status change: a fully paid order whose total rose becomes Partially paid", () => {
    const view = editPaymentView({ before: block({ paymentStatus: "VERIFIED", amountReceived: "210.00", remainingBalance: "0.00" }), after: block({ paymentStatus: "PARTIALLY_PAID", amountReceived: "210.00", remainingBalance: "60.00" }) })!;
    expect(view).toMatchObject({ statusFrom: "VERIFIED", statusTo: "PARTIALLY_PAID", statusChanged: true });
  });

  it("reports an overpayment when the new total drops below what was received", () => {
    const view = editPaymentView({ before: block({}), after: block({ overpaid: "25.50", remainingBalance: "0.00" }) })!;
    expect(view.hasOverpaid).toBe(true);
    expect(view.overpaid).toBe("25.50");
  });
});

describe("stockWillNotMove", () => {
  it("is true once the goods have left or the order is cancelled (stockAdjusts false)", () => {
    expect(stockWillNotMove({ stockAdjusts: false })).toBe(true);
    expect(stockWillNotMove({ stockAdjusts: true })).toBe(false);
  });
});

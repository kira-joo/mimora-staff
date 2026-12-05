import { describe, expect, it } from "vitest";
import type { OrderEditQuote } from "src/api/order-edit.endpoints";
import { editDepositView, stockWillNotMove } from "./edit-order-deposit";

type Block = NonNullable<OrderEditQuote["deposit"]>["before"];

const block = (o: Partial<Block>): Block => ({
  paymentStatus: "PARTIALLY_PAID", depositRequired: "105.00", amountReceived: "105.00", depositOutstanding: "0.00", remainingBalance: "105.00", overpaid: "0.00", ...o,
});

describe("editDepositView", () => {
  it("is undefined for a legacy order (the quote carries no deposit)", () => {
    expect(editDepositView(undefined)).toBeUndefined();
  });

  it("shows deposit before and after, the unchanged amount received, and what is now due", () => {
    const view = editDepositView({ before: block({}), after: block({ depositRequired: "135.00", depositOutstanding: "30.00", remainingBalance: "165.00" }) })!;
    expect(view).toMatchObject({ depositBefore: "105.00", depositAfter: "135.00", depositChanged: true, amountReceived: "105.00", depositOutstanding: "30.00", remainingBalance: "165.00", hasOverpaid: false });
    expect(view.statusChanged).toBe(false);
  });

  it("compares deposits as decimals — 105.0 and 105.00 are the same deposit", () => {
    expect(editDepositView({ before: block({ depositRequired: "105.0" }), after: block({}) })!.depositChanged).toBe(false);
  });

  it("flags a status change: a fully paid order whose total rose becomes Partially paid", () => {
    const view = editDepositView({ before: block({ paymentStatus: "VERIFIED", amountReceived: "210.00", remainingBalance: "0.00" }), after: block({ paymentStatus: "PARTIALLY_PAID", amountReceived: "210.00", remainingBalance: "60.00" }) })!;
    expect(view).toMatchObject({ statusFrom: "VERIFIED", statusTo: "PARTIALLY_PAID", statusChanged: true });
  });

  it("reports an overpayment when the new total drops below what was received", () => {
    const view = editDepositView({ before: block({}), after: block({ overpaid: "25.50", remainingBalance: "0.00" }) })!;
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

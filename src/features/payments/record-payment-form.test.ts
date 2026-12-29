import { describe, expect, it } from "vitest";
import { recordPaymentBody, recordPaymentErrors } from "./record-payment-form";

const partial = { unpaid: "450.00", partial: true };
const values = (overrides: Partial<{ method: string; amount: string; note: string }> = {}) => ({ method: "CASH", amount: "450.00", note: "", ...overrides });

describe("recordPaymentErrors", () => {
  it("accepts cash for all or part of what is unpaid", () => {
    expect(recordPaymentErrors(values(), partial)).toEqual({});
    expect(recordPaymentErrors(values({ amount: "200" }), partial)).toEqual({});
  });

  it("needs a method, and a note when it is Other", () => {
    expect(recordPaymentErrors(values({ method: "" }), partial).method).toBeDefined();
    expect(recordPaymentErrors(values({ method: "BITCOIN" }), partial).method).toBeDefined();
    expect(recordPaymentErrors(values({ method: "OTHER", note: "  " }), partial).note).toBeDefined();
    expect(recordPaymentErrors(values({ method: "OTHER", note: "store credit" }), partial)).toEqual({});
  });

  it("refuses zero, a malformed amount and more than what is unpaid", () => {
    for (const amount of ["0", "0.00", "", "12.345", "-5", "abc", "450.01"]) expect(recordPaymentErrors(values({ amount }), partial).amount, amount).toBeDefined();
  });

  it("a legacy order takes its whole total only", () => {
    expect(recordPaymentErrors(values({ amount: "200" }), { unpaid: "450.00", partial: false }).amount).toMatch(/as a whole/);
    expect(recordPaymentErrors(values({ amount: "450" }), { unpaid: "450.00", partial: false })).toEqual({});
  });
});

describe("recordPaymentBody", () => {
  it("trims, and sends a note only when there is one", () => {
    expect(recordPaymentBody(values({ amount: " 450.00 " }))).toEqual({ method: "CASH", amount: "450.00" });
    expect(recordPaymentBody(values({ note: " استلمها أحمد " }))).toEqual({ method: "CASH", amount: "450.00", note: "استلمها أحمد" });
  });
});

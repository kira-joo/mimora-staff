import { toMoney } from "@kira-joo/toolkit-common";
import { describe, expect, it } from "vitest";
import {
  NO_VERIFIED_PAYMENT_MESSAGE,
  PAYMENT_POLICY_VERSION,
  isPolicyOrder,
  paymentSummary,
  policyConfirmable,
  policyPaymentFields,
  policyPaymentStatus,
  transitionPolicyContext,
} from "./payment-policy";

describe("paymentSummary", () => {
  const summary = (total: string, received: string) => {
    const result = paymentSummary({ total: toMoney(total), amountReceived: toMoney(received) });
    return { remainingBalance: result.remainingBalance.toFixed(2), overpaid: result.overpaid.toFixed(2) };
  };

  it("nothing received: the whole total is outstanding", () => {
    expect(summary("210", "0")).toEqual({ remainingBalance: "210.00", overpaid: "0.00" });
  });

  it("part received: the rest is the remaining balance (the 1470 / 500 example)", () => {
    expect(summary("1470", "500")).toEqual({ remainingBalance: "970.00", overpaid: "0.00" });
  });

  it("the whole total: nothing owed", () => {
    expect(summary("210", "210")).toEqual({ remainingBalance: "0.00", overpaid: "0.00" });
  });

  it("more than the total: overpaid, never a negative balance", () => {
    expect(summary("210", "215.50")).toEqual({ remainingBalance: "0.00", overpaid: "5.50" });
  });

  it("has no deposit figure at all", () => {
    expect(Object.keys(paymentSummary({ total: toMoney("1"), amountReceived: toMoney("0") })).sort()).toEqual(["overpaid", "remainingBalance"]);
  });
});

describe("policyConfirmable — some verified money, or nothing to pay; no percentage and no minimum", () => {
  const confirmable = (received: string, total: string) => policyConfirmable({ amountReceived: toMoney(received), total: toMoney(total) });

  it("500 verified of 1470 is confirmable (far below the old 50% gate)", () => {
    expect(confirmable("500", "1470")).toBe(true);
  });

  it("any positive verified amount is enough, however small", () => {
    expect(confirmable("200", "1470")).toBe(true);
    expect(confirmable("0.01", "1470")).toBe(true);
  });

  it("the full total and an overpayment are confirmable", () => {
    expect(confirmable("1470", "1470")).toBe(true);
    expect(confirmable("1500", "1470")).toBe(true);
  });

  it("nothing verified is not confirmable — an uploaded receipt never counts, only verified money does", () => {
    expect(confirmable("0", "1470")).toBe(false);
  });

  it("a zero-total order has nothing to pay, so it is confirmable", () => {
    expect(confirmable("0", "0")).toBe(true);
  });

  it("the refusal sentence says to verify a receipt and never mentions a deposit", () => {
    expect(NO_VERIFIED_PAYMENT_MESSAGE).toBe("No payment has been verified yet — verify a receipt or record a payment before confirming.");
  });
});

describe("policyPaymentStatus — derived from what staff verified, never from claims", () => {
  const status = (input: { pending?: boolean; received?: string; total?: string; rejected?: boolean }) =>
    policyPaymentStatus({ hasPendingProof: input.pending ?? false, amountReceived: toMoney(input.received ?? "0"), total: toMoney(input.total ?? "200"), lastProofRejected: input.rejected ?? false });

  it("a pending proof is SUBMITTED, whatever else is true", () => {
    expect(status({ pending: true })).toBe("SUBMITTED");
    expect(status({ pending: true, received: "200" })).toBe("SUBMITTED");
    expect(status({ pending: true, received: "50", rejected: true })).toBe("SUBMITTED");
  });

  it("verified money covering the total is VERIFIED", () => {
    expect(status({ received: "200" })).toBe("VERIFIED");
    expect(status({ received: "250" })).toBe("VERIFIED");
  });

  it("some verified money is PARTIALLY_PAID, also after a later rejection", () => {
    expect(status({ received: "100" })).toBe("PARTIALLY_PAID");
    expect(status({ received: "0.01" })).toBe("PARTIALLY_PAID");
    expect(status({ received: "100", rejected: true })).toBe("PARTIALLY_PAID");
  });

  it("no money: REJECTED after a rejection, AWAITING_PAYMENT otherwise", () => {
    expect(status({ rejected: true })).toBe("REJECTED");
    expect(status({})).toBe("AWAITING_PAYMENT");
  });

  it("a zero-total order with nothing received is not VERIFIED (no money was ever verified)", () => {
    expect(status({ total: "0", received: "0" })).toBe("AWAITING_PAYMENT");
  });
});

describe("isPolicyOrder / transitionPolicyContext / policyPaymentFields", () => {
  it("any truthy policy stamp is a policy order; absent or empty is legacy", () => {
    expect(isPolicyOrder({ payment: { policy: PAYMENT_POLICY_VERSION } })).toBe(true);
    expect(isPolicyOrder({ payment: { policy: "SOMETHING_ELSE" } })).toBe(true);
    expect(isPolicyOrder({ payment: {} })).toBe(false);
    expect(isPolicyOrder({ payment: { policy: "" } })).toBe(false);
    expect(isPolicyOrder({ payment: { policy: null } })).toBe(false);
  });

  it("a legacy order has no transition context and no wire fields", () => {
    expect(transitionPolicyContext({ payment: {} })).toBeUndefined();
    expect(policyPaymentFields({}, toMoney("100"))).toBeUndefined();
  });

  it("a stamped order's context is its verified money and its total; a missing amountReceived reads as zero", () => {
    const context = transitionPolicyContext({ total: toMoney("1470"), payment: { policy: PAYMENT_POLICY_VERSION } });
    expect(context?.amountReceived.toFixed(2)).toBe("0.00");
    expect(context?.total.toFixed(2)).toBe("1470.00");
    expect(Object.keys(context!).sort()).toEqual(["amountReceived", "total"]);
  });

  it("wire fields are decimal strings and carry no deposit fields", () => {
    expect(policyPaymentFields({ policy: PAYMENT_POLICY_VERSION, amountReceived: toMoney("500") }, toMoney("1470"))).toEqual({
      policy: "DEPOSIT_50_V1",
      amountReceived: "500.00",
      remainingBalance: "970.00",
      overpaid: "0.00",
    });
  });

  it("a legacy depositRequired left on an old document is ignored", () => {
    const fields = policyPaymentFields({ policy: PAYMENT_POLICY_VERSION, amountReceived: toMoney("0"), depositRequired: toMoney("735") } as never, toMoney("1470"));
    expect(fields).not.toHaveProperty("depositRequired");
  });
});

import { toMoney } from "@kira-joo/toolkit-common";
import { describe, expect, it } from "vitest";
import {
  PAYMENT_POLICY_VERSION,
  depositShortfallMessage,
  depositSummary,
  isPolicyOrder,
  policyPaymentFields,
  policyPaymentStatus,
  requiredDeposit,
  transitionPolicyContext,
} from "./payment-policy";

const deposit = (total: string) => requiredDeposit(toMoney(total)).toFixed(2);

describe("requiredDeposit — at least 50%, rounded UP to the next multiple of EGP 5", () => {
  it.each([
    ["102", "55.00"], // 51 -> 55
    ["105", "55.00"], // 52.5 -> 55
    ["106", "55.00"], // 53 -> 55
    ["110", "55.00"], // 55 -> 55
    ["100", "50.00"], // exactly 50
    ["0", "0.00"],
    ["0.01", "5.00"], // 0.005 -> 5
    ["100.01", "55.00"], // 50.005 -> 55
    ["999.99", "500.00"], // 499.995 -> 500
    ["1000", "500.00"],
    ["1001", "505.00"], // 500.5 -> 505
    ["905", "455.00"], // 452.5 -> 455
    ["9999999999999.99", "5000000000000.00"],
  ])("total %s -> deposit %s", (total, expected) => {
    expect(deposit(total)).toBe(expected);
  });

  it("102 -> 55 and 110 -> 55 hold at the stated boundaries (never 105 / 110: that would be the total, not the deposit)", () => {
    expect(deposit("210")).toBe("105.00");
    expect(deposit("212")).toBe("110.00"); // 106 -> 110
    expect(deposit("220")).toBe("110.00");
  });

  it("is never below half the total, is a multiple of 5, and is less than half + 5, for every total up to 600.00 in 0.01 steps", () => {
    for (let cents = 0; cents <= 60_000; cents += 1) {
      const total = toMoney(cents).div(100);
      const dep = requiredDeposit(total);
      expect(dep.mul(2).greaterThanOrEqualTo(total)).toBe(true);
      expect(dep.mod(5).isZero()).toBe(true);
      expect(dep.minus(total.div(2)).lessThan(5)).toBe(true);
    }
  });

  it("is exact Decimal arithmetic — a float-accumulated total gives the same answer as the string", () => {
    // 0.1 + 0.2 in floats is 0.30000000000000004; the engine only ever sees the Decimal.
    expect(requiredDeposit(toMoney("0.10").plus(toMoney("0.20"))).toFixed(2)).toBe("5.00");
    expect(requiredDeposit(toMoney("10")).toFixed(2)).toBe("5.00");
    expect(requiredDeposit(toMoney("10.01")).toFixed(2)).toBe("10.00"); // 5.005 -> 10
  });

  it("a negative or zero total needs no deposit", () => {
    expect(deposit("-5")).toBe("0.00");
  });
});

describe("depositSummary", () => {
  const summary = (total: string, dep: string, received: string) =>
    depositSummary({ total: toMoney(total), depositRequired: toMoney(dep), amountReceived: toMoney(received) });
  const plain = (s: ReturnType<typeof summary>) => ({
    depositOutstanding: s.depositOutstanding.toFixed(2),
    remainingBalance: s.remainingBalance.toFixed(2),
    overpaid: s.overpaid.toFixed(2),
    depositMet: s.depositMet,
  });

  it("nothing received: the whole deposit and the whole total are outstanding", () => {
    expect(plain(summary("210", "105", "0"))).toEqual({ depositOutstanding: "105.00", remainingBalance: "210.00", overpaid: "0.00", depositMet: false });
  });

  it("part of the deposit received", () => {
    expect(plain(summary("210", "105", "50"))).toEqual({ depositOutstanding: "55.00", remainingBalance: "160.00", overpaid: "0.00", depositMet: false });
  });

  it("exactly the deposit: met, balance still owed", () => {
    expect(plain(summary("210", "105", "105"))).toEqual({ depositOutstanding: "0.00", remainingBalance: "105.00", overpaid: "0.00", depositMet: true });
  });

  it("the whole total: nothing owed", () => {
    expect(plain(summary("210", "105", "210"))).toEqual({ depositOutstanding: "0.00", remainingBalance: "0.00", overpaid: "0.00", depositMet: true });
  });

  it("more than the total: overpaid, never a negative balance", () => {
    expect(plain(summary("210", "105", "215.50"))).toEqual({ depositOutstanding: "0.00", remainingBalance: "0.00", overpaid: "5.50", depositMet: true });
  });

  it("a zero deposit is met by zero", () => {
    expect(plain(summary("0", "0", "0")).depositMet).toBe(true);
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

  it("a stamped order's missing amountReceived reads as zero", () => {
    const context = transitionPolicyContext({ payment: { policy: PAYMENT_POLICY_VERSION, depositRequired: toMoney("55") } });
    expect(context?.amountReceived.toFixed(2)).toBe("0.00");
    expect(context?.depositRequired.toFixed(2)).toBe("55.00");
  });

  it("wire fields are decimal strings", () => {
    expect(policyPaymentFields({ policy: PAYMENT_POLICY_VERSION, depositRequired: toMoney("105"), amountReceived: toMoney("50") }, toMoney("210"))).toEqual({
      policy: "DEPOSIT_50_V1",
      depositRequired: "105.00",
      amountReceived: "50.00",
      depositOutstanding: "55.00",
      remainingBalance: "160.00",
      overpaid: "0.00",
      depositMet: false,
    });
  });

  it("the shortfall message names the deposit and what is verified so far", () => {
    expect(depositShortfallMessage(toMoney("105"), toMoney("50"))).toBe("The required deposit (EGP 105.00) has not been verified — EGP 50.00 verified so far.");
  });
});

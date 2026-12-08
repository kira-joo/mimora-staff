import { ConflictError } from "@kira-joo/backend-toolkit-core";
import { toMoney } from "@kira-joo/toolkit-common";
import { describe, expect, it } from "vitest";
import { assertPaymentTransition, assertTransition, canTransitionPayment, paymentAllowsTransition } from "./order-state-machine";
import type { OrderStatus, PaymentStatus } from "./order-state.types";

const policy = (received: string, total = "1470") => ({ amountReceived: toMoney(received), total: toMoney(total) });

describe("assertTransition — an order placed under the payment policy", () => {
  it("refuses CONFIRMED while nothing is verified, whatever the payment status says (a pending receipt is not money)", () => {
    for (const paymentStatus of ["AWAITING_PAYMENT", "SUBMITTED", "REJECTED"] as const) {
      expect(() => assertTransition({ from: "PLACED", to: "CONFIRMED", mode: "DELIVERY", paymentStatus, policy: policy("0") })).toThrow(ConflictError);
    }
    expect(() => assertTransition({ from: "PLACED", to: "CONFIRMED", mode: "DELIVERY", paymentStatus: "SUBMITTED", policy: policy("0") })).toThrow(
      "No payment has been verified yet — verify a receipt before confirming."
    );
  });

  it("allows CONFIRMED with ANY verified amount — 500 of 1470 and 200 of 1470, no percentage, no minimum", () => {
    expect(() => assertTransition({ from: "PLACED", to: "CONFIRMED", mode: "DELIVERY", paymentStatus: "PARTIALLY_PAID", policy: policy("500") })).not.toThrow();
    expect(() => assertTransition({ from: "PLACED", to: "CONFIRMED", mode: "DELIVERY", paymentStatus: "PARTIALLY_PAID", policy: policy("200") })).not.toThrow();
    expect(() => assertTransition({ from: "PLACED", to: "CONFIRMED", mode: "PICKUP", paymentStatus: "PARTIALLY_PAID", policy: policy("0.01") })).not.toThrow();
    expect(() => assertTransition({ from: "PLACED", to: "CONFIRMED", mode: "DELIVERY", paymentStatus: "VERIFIED", policy: policy("1470") })).not.toThrow();
  });

  it("a zero-total order is confirmable with nothing received", () => {
    expect(() => assertTransition({ from: "PLACED", to: "CONFIRMED", mode: "DELIVERY", paymentStatus: "AWAITING_PAYMENT", policy: policy("0", "0") })).not.toThrow();
  });

  it("allows every hand-over with the balance outstanding — no balance gate, no VERIFIED requirement", () => {
    const hops: Array<[OrderStatus, OrderStatus, "DELIVERY" | "PICKUP"]> = [
      ["PROCESSING", "SHIPPED", "DELIVERY"],
      ["SHIPPED", "IN_TRANSIT", "DELIVERY"],
      ["SHIPPED", "DELIVERED", "DELIVERY"],
      ["PROCESSING", "READY_FOR_PICKUP", "PICKUP"],
      ["READY_FOR_PICKUP", "COLLECTED", "PICKUP"],
    ];
    for (const paymentStatus of ["PARTIALLY_PAID", "SUBMITTED", "AWAITING_PAYMENT", "REJECTED", "VERIFIED"] as const) {
      for (const [from, to, mode] of hops) {
        expect(() => assertTransition({ from, to, mode, paymentStatus, policy: policy("105") })).not.toThrow();
      }
    }
  });

  it("blocks a hand-over (and a confirmation) once the payment was refunded, but never a cancellation", () => {
    expect(() => assertTransition({ from: "PROCESSING", to: "SHIPPED", mode: "DELIVERY", paymentStatus: "REFUNDED", policy: policy("105") })).toThrow(/refunded/);
    expect(() => assertTransition({ from: "PLACED", to: "CONFIRMED", mode: "DELIVERY", paymentStatus: "REFUNDED", policy: policy("105") })).toThrow(/refunded/);
    expect(() => assertTransition({ from: "PROCESSING", to: "CANCELLED", mode: "DELIVERY", paymentStatus: "REFUNDED", policy: policy("105"), reason: "x" })).not.toThrow();
  });

  it("never gates PROCESSING or cancellation", () => {
    expect(() => assertTransition({ from: "CONFIRMED", to: "PROCESSING", mode: "DELIVERY", paymentStatus: "PARTIALLY_PAID", policy: policy("0") })).not.toThrow();
    expect(() => assertTransition({ from: "PLACED", to: "CANCELLED", mode: "DELIVERY", paymentStatus: "AWAITING_PAYMENT", policy: policy("0"), reason: "x" })).not.toThrow();
  });

  it("still enforces the structural rules (map, mode, reason)", () => {
    expect(() => assertTransition({ from: "PLACED", to: "SHIPPED", mode: "DELIVERY", paymentStatus: "VERIFIED", policy: policy("500") })).toThrow(/cannot move/);
    expect(() => assertTransition({ from: "PLACED", to: "CANCELLED", mode: "DELIVERY", paymentStatus: "AWAITING_PAYMENT", policy: policy("0") })).toThrow(/requires a reason/);
  });
});

describe("assertTransition — a legacy (unstamped) order is judged exactly as before", () => {
  it("confirming needs no money at all", () => {
    for (const paymentStatus of ["NOT_REQUIRED", "AWAITING_PAYMENT", "SUBMITTED", "REJECTED"] as const) {
      expect(() => assertTransition({ from: "PLACED", to: "CONFIRMED", mode: "DELIVERY", paymentStatus })).not.toThrow();
    }
  });

  it("a hand-over still needs NOT_REQUIRED or VERIFIED — PARTIALLY_PAID never settles a legacy order", () => {
    for (const paymentStatus of ["PARTIALLY_PAID", "AWAITING_PAYMENT", "SUBMITTED", "REJECTED", "REFUNDED"] as const) {
      expect(() => assertTransition({ from: "PROCESSING", to: "SHIPPED", mode: "DELIVERY", paymentStatus })).toThrow("Payment has not been verified — verify the receipt before shipping.");
      expect(paymentAllowsTransition("SHIPPED", paymentStatus)).toBe(false);
    }
    for (const paymentStatus of ["VERIFIED", "NOT_REQUIRED"] as const) {
      expect(paymentAllowsTransition("SHIPPED", paymentStatus)).toBe(true);
    }
  });
});

describe("paymentAllowsTransition with a policy", () => {
  it("gates CONFIRMED on `confirmable`, allows hand-over unless refunded", () => {
    expect(paymentAllowsTransition("CONFIRMED", "AWAITING_PAYMENT", { confirmable: false })).toBe(false);
    expect(paymentAllowsTransition("CONFIRMED", "PARTIALLY_PAID", { confirmable: true })).toBe(true);
    expect(paymentAllowsTransition("CONFIRMED", "REFUNDED", { confirmable: true })).toBe(false);
    expect(paymentAllowsTransition("SHIPPED", "PARTIALLY_PAID", { confirmable: true })).toBe(true);
    expect(paymentAllowsTransition("SHIPPED", "REFUNDED", { confirmable: true })).toBe(false);
    expect(paymentAllowsTransition("CANCELLED", "REFUNDED", { confirmable: false })).toBe(true);
  });
});

describe("payment transitions", () => {
  const legacyEdges: Record<PaymentStatus, readonly PaymentStatus[]> = {
    NOT_REQUIRED: ["VERIFIED", "REFUNDED"],
    AWAITING_PAYMENT: ["SUBMITTED"],
    SUBMITTED: ["VERIFIED", "REJECTED"],
    REJECTED: ["AWAITING_PAYMENT", "SUBMITTED"],
    VERIFIED: ["REFUNDED"],
    REFUNDED: [],
    PARTIALLY_PAID: [],
  };
  const policyEdges: Record<PaymentStatus, readonly PaymentStatus[]> = {
    NOT_REQUIRED: [],
    AWAITING_PAYMENT: ["SUBMITTED"],
    SUBMITTED: ["PARTIALLY_PAID", "VERIFIED", "REJECTED"],
    PARTIALLY_PAID: ["SUBMITTED", "VERIFIED", "REFUNDED"],
    REJECTED: ["SUBMITTED"],
    VERIFIED: ["PARTIALLY_PAID", "REFUNDED"],
    REFUNDED: [],
  };
  const ALL = Object.keys(legacyEdges) as PaymentStatus[];

  it("the legacy table is exactly what it was — no edge reaches or leaves PARTIALLY_PAID", () => {
    for (const from of ALL) for (const to of ALL) expect(canTransitionPayment(from, to)).toBe(legacyEdges[from].includes(to));
  });

  it("the payment-policy table is exactly as decided", () => {
    for (const from of ALL) for (const to of ALL) expect(canTransitionPayment(from, to, true)).toBe(policyEdges[from].includes(to));
  });

  it("a fully paid order takes no further proof; a partially paid one does", () => {
    expect(canTransitionPayment("VERIFIED", "SUBMITTED", true)).toBe(false);
    expect(canTransitionPayment("PARTIALLY_PAID", "SUBMITTED", true)).toBe(true);
  });

  it("assertPaymentTransition honours the policy flag", () => {
    expect(() => assertPaymentTransition("PARTIALLY_PAID", "REFUNDED", undefined, true)).not.toThrow();
    expect(() => assertPaymentTransition("PARTIALLY_PAID", "REFUNDED")).toThrow(/cannot move/);
  });
});

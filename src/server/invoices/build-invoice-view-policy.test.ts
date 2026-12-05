import { toMoney } from "@kira-joo/toolkit-common";
import { describe, expect, it } from "vitest";
import { buildInvoiceView, type InvoiceSource } from "./build-invoice-view";

const placedAt = new Date("2026-03-01T10:00:00Z");

function source(payment: InvoiceSource["order"]["payment"]): InvoiceSource {
  return {
    order: {
      orderNumber: "ORD-000007",
      invoiceNumber: "INV-000003",
      invoiceSnapshot: { issuedAt: placedAt, tax: { mode: "ADDED", rate: 0 } },
      placedAt,
      status: "PLACED",
      guestName: "Mona Adel",
      guestPhone: "+201000000001",
      fulfilment: { mode: "PICKUP", fee: toMoney("0.00") },
      subtotal: toMoney("210.00"),
      discount: toMoney("0.00"),
      tax: toMoney("0.00"),
      total: toMoney("210.00"),
      refundedTotal: toMoney("0.00"),
      payment,
      timeline: [{ type: "ORDER_PLACED", at: placedAt, actorType: "CUSTOMER" }],
    },
    lines: [{ lineNumber: 1, sku: "SKU-A", productName: "Shirt", variantDescription: "Olive / M", quantity: 1, unitPrice: toMoney("210.00"), lineTotal: toMoney("210.00"), lineDiscount: toMoney("0.00") }],
  };
}

describe("buildInvoiceView — the payment block", () => {
  it("a deposit-policy invoice states the policy, the deposit, what was received and what remains", () => {
    const view = buildInvoiceView(source({ method: "INSTAPAY", status: "PARTIALLY_PAID", policy: "DEPOSIT_50_V1", depositRequired: toMoney("105"), amountReceived: toMoney("50") }))!;
    expect(view.payment).toEqual({ method: "INSTAPAY", status: "PARTIALLY_PAID", policy: "DEPOSIT_50_V1", depositRequired: "105.00", amountReceived: "50.00", remainingBalance: "160.00" });
  });

  it("an overpaid invoice never shows a negative balance", () => {
    const view = buildInvoiceView(source({ method: "INSTAPAY", status: "VERIFIED", policy: "DEPOSIT_50_V1", depositRequired: toMoney("105"), amountReceived: toMoney("215") }))!;
    expect(view.payment.remainingBalance).toBe("0.00");
  });

  it("LEGACY: a legacy invoice carries method and status alone", () => {
    const view = buildInvoiceView(source({ method: "COD", status: "NOT_REQUIRED" }))!;
    expect(view.payment).toEqual({ method: "COD", status: "NOT_REQUIRED" });
  });
});

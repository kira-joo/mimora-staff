import { describe, expect, it } from "vitest";
import type { InvoiceDocument } from "src/api/orders.endpoints";
import { invoicePaymentRows, packingSlipPaymentLine } from "./payment-lines";

describe("packingSlipPaymentLine", () => {
  it("only the legacy COD method tells the courier to collect cash", () => {
    expect(packingSlipPaymentLine("COD")).toEqual({ text: "Collect payment on delivery", emphasis: true });
  });
  it.each(["INSTAPAY", "VODAFONE_CASH", "WALLET"])("%s names the method and never uses cash wording", (method) => {
    const line = packingSlipPaymentLine(method);
    expect(line.emphasis).toBe(false);
    expect(line.text).toMatch(/^Payment: /);
    expect(line.text.toLowerCase()).not.toMatch(/collect|cash on delivery|\d/);
  });
});

describe("invoicePaymentRows", () => {
  const payment = (extra: Partial<InvoiceDocument["payment"]>): InvoiceDocument["payment"] => ({ method: "INSTAPAY", status: "PARTIALLY_PAID", ...extra });

  it("a legacy invoice adds nothing", () => {
    expect(invoicePaymentRows({ method: "COD", status: "NOT_REQUIRED" })).toEqual([]);
  });
  it("a policy invoice prints amount received and remaining balance, never a deposit requirement", () => {
    expect(invoicePaymentRows(payment({ policy: "DEPOSIT_50_V1", amountReceived: "105.00", remainingBalance: "105.00" }))).toEqual([
      { label: "Amount received", amount: "105.00" },
      { label: "Remaining balance", amount: "105.00" },
    ]);
  });
});

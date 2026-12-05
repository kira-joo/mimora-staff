import { describe, expect, it } from "vitest";
import type { InvoiceDocument } from "src/api/orders.endpoints";
import { invoiceDepositRows, packingSlipPaymentLine } from "./payment-lines";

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

describe("invoiceDepositRows", () => {
  const payment = (extra: Partial<InvoiceDocument["payment"]>): InvoiceDocument["payment"] => ({ method: "INSTAPAY", status: "PARTIALLY_PAID", ...extra });

  it("a legacy invoice adds nothing", () => {
    expect(invoiceDepositRows({ method: "COD", status: "NOT_REQUIRED" })).toEqual([]);
  });
  it("a deposit-policy invoice prints deposit required, amount received and remaining balance", () => {
    expect(invoiceDepositRows(payment({ policy: "DEPOSIT_50_V1", depositRequired: "105.00", amountReceived: "105.00", remainingBalance: "105.00" }))).toEqual([
      { label: "Deposit required", amount: "105.00" },
      { label: "Amount received", amount: "105.00" },
      { label: "Remaining balance", amount: "105.00" },
    ]);
  });
});

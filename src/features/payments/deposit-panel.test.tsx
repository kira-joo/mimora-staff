import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { OrderDetail } from "src/api/orders.endpoints";
import { StoreFormatProvider } from "src/common/format/store-format";
import { DepositPanel } from "./deposit-panel";

const order = (payment: Partial<OrderDetail["payment"]>) => ({ total: "210.00", payment: { method: "INSTAPAY", status: "AWAITING_PAYMENT", ...payment } }) as OrderDetail;
const render = (value: OrderDetail) => renderToStaticMarkup(<StoreFormatProvider currency="EGP" timeZone="Africa/Cairo"><DepositPanel order={value} /></StoreFormatProvider>);

describe("DepositPanel", () => {
  it("renders nothing for a legacy order", () => {
    expect(render(order({ method: "COD", status: "NOT_REQUIRED" }))).toBe("");
  });

  it("explains the unmet deposit in text, and lists the figures and proof history", () => {
    const html = render(order({
      policy: "DEPOSIT_50_V1", depositRequired: "105.00", amountReceived: "50.00", depositOutstanding: "55.00", remainingBalance: "160.00", overpaid: "0.00", depositMet: false, status: "PARTIALLY_PAID",
      proofs: [{ proofId: "p1", status: "VERIFIED", submittedAt: "2026-12-01T10:00:00.000Z", amountClaimed: "50.00", amountVerified: "50.00" }],
    }));
    expect(html).toContain("Deposit required");
    expect(html).toContain("Deposit outstanding");
    expect(html).toContain("Confirm needs the");
    expect(html).toContain("Proof history");
    expect(html).toContain("Customer says");
    // The balance is a note, never a disabled control.
    expect(html).toContain("before shipping");
    expect(html).not.toContain("<button");
  });

  it("says the deposit is verified once met", () => {
    const html = render(order({ policy: "DEPOSIT_50_V1", depositRequired: "105.00", amountReceived: "105.00", depositOutstanding: "0.00", remainingBalance: "105.00", overpaid: "0.00", depositMet: true, status: "PARTIALLY_PAID" }));
    expect(html).toContain("Deposit verified.");
    expect(html).not.toContain("Confirm needs the");
  });
});

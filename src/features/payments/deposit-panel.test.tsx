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

  it("the 1470 / 500 example shows total, amount received and remaining balance — and no deposit rows or blocker", () => {
    const html = render({
      ...order({ policy: "DEPOSIT_50_V1", amountReceived: "500.00", remainingBalance: "970.00", overpaid: "0.00", status: "PARTIALLY_PAID",
        proofs: [{ proofId: "p1", status: "VERIFIED", submittedAt: "2026-12-01T10:00:00.000Z", amountClaimed: "500.00", amountVerified: "500.00" }] }),
      total: "1470.00",
    } as OrderDetail);
    expect(html).toContain("Order total");
    expect(html).toMatch(/EGP\s1,470\.00/);
    expect(html).toContain("Amount received");
    expect(html).toMatch(/EGP\s500\.00/);
    expect(html).toContain("Remaining balance");
    expect(html).toMatch(/EGP\s970\.00/);
    expect(html).not.toMatch(/deposit/i);
    expect(html).not.toContain("Confirm needs the");
    expect(html).not.toContain("before confirming");
    expect(html).toContain("Payment history");
    expect(html).toContain("Customer says");
    // The balance is a note, never a disabled control.
    expect(html).toContain("before shipping");
    expect(html).not.toContain("<button");
  });

  it("with nothing verified, shows the short hint to verify a receipt first", () => {
    const html = render(order({ policy: "DEPOSIT_50_V1", amountReceived: "0.00", remainingBalance: "210.00", overpaid: "0.00", status: "SUBMITTED" }));
    expect(html).toContain("Verify a receipt or record a payment before confirming.");
    expect(html).not.toMatch(/deposit/i);
  });
});

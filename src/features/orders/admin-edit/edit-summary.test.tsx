import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { StoreFormatProvider } from "src/common/format/store-format";
import { customLine, editable, line, payment, quote, snapshot } from "./admin-edit-fixtures";
import { EditSummary } from "./edit-summary";

const html = (props: Partial<Parameters<typeof EditSummary>[0]> = {}) =>
  renderToStaticMarkup(
    <StoreFormatProvider currency="EGP" timeZone="Africa/Cairo">
      <EditSummary editable={editable()} {...props} />
    </StoreFormatProvider>
  );

describe("EditSummary", () => {
  it("before review shows the current totals and asks for a review, with no 'after' figures", () => {
    const out = html();
    expect(out).toContain('data-testid="summary-hint"');
    expect(out).not.toContain('data-testid="total-change"');
    expect(out).toContain("290.00");
    expect(out).toContain("Payment today");
  });

  it("after review shows before → after for every total line and the signed change", () => {
    const out = html({ quote: quote() });
    for (const label of ["Subtotal", "Discount", "Delivery", "Gift wrap", "Tax", "Total"]) expect(out).toContain(label);
    expect(out).toContain("250.00");
    expect(out).toContain("350.00");
    expect(out).toContain("290.00");
    expect(out).toContain("390.00");
    expect(out).toMatch(/Change in total[\s\S]*\+[^<]*100\.00/);
    expect(out).toContain('data-testid="change-list"');
    expect(out).toContain("Quantity: 2 → 3");
  });

  it("a negative change is shown with a minus, never as a bare negative number", () => {
    const out = html({ quote: quote({ totalChange: "-50.00" }) });
    expect(out).toMatch(/Change in total[\s\S]*−[^<]*50\.00/);
  });

  it("names the discount source and marks a staff-set delivery fee", () => {
    const after = snapshot({ discount: "30.00", discountSource: { kind: "MANUAL", reason: "price match" }, shippingFee: "0.00", shippingFeeOverridden: true });
    const out = html({ quote: quote({ after }) });
    expect(out).toContain("Manual discount — price match");
    expect(out).toContain("Set by staff");
  });

  it("shows the payment picture for a policy order: received, remaining before → after, status", () => {
    const out = html({ quote: quote() });
    expect(out).toContain("Payment after this change");
    expect(out).toContain("Amount received");
    expect(out).toContain("100.00");
    expect(out).toContain("190.00");
    expect(out).toContain("290.00");
    expect(out).toContain("Partially paid");
    expect(out).toMatch(/never charges or refunds/i);
  });

  it("shows overpaid and the warnings when the new total is below what was received", () => {
    const out = html({
      quote: quote({
        payment: { before: payment(), after: payment({ remainingBalance: "0.00", overpaid: "60.00", paymentStatus: "VERIFIED" }) },
        warnings: ["The customer has paid 60.00 more than the new total. No refund is made automatically."],
      }),
    });
    expect(out).toContain("Overpaid");
    expect(out).toContain("60.00");
    expect(out).toContain('data-testid="warnings"');
    expect(out).toContain("No refund is made automatically");
    expect(out).toContain("Verified");
  });

  it("omits the payment block for a legacy order with no payment picture", () => {
    const out = html({ editable: editable({ payment: undefined }), quote: quote({ payment: undefined }) });
    expect(out).not.toContain('data-testid="payment-picture"');
  });

  it("lists stock movements as reserved / released with the SKU", () => {
    const out = html({ quote: quote({ stock: { adjusts: true, movements: [{ variantId: "v1", sku: "LIN-BLU-M", delta: -1 }, { variantId: "v2", sku: "CAP-1", delta: 2 }] } }) });
    expect(out).toContain("LIN-BLU-M");
    expect(out).toContain("−1 reserved");
    expect(out).toContain("+2 released");
  });

  it("says stock will not be adjusted for a status that holds none", () => {
    const out = html({ editable: editable({ status: "DELIVERED", stockAdjusts: false }), quote: quote({ stock: { adjusts: false, note: "Stock was not adjusted: the order is DELIVERED", movements: [] } }) });
    expect(out).toContain("Stock will not be adjusted");
    expect(out).toContain("Delivered");
    expect(out).not.toContain("reserved");
  });

  it("flags a quote the form has moved on from", () => {
    expect(html({ quote: quote(), outdated: true })).toContain('data-testid="summary-outdated"');
    expect(html({ quote: quote() })).not.toContain('data-testid="summary-outdated"');
  });

  it("renders Arabic and mixed-script names with dir=auto in the change list", () => {
    const out = html({ quote: quote() });
    expect(out).toContain('dir="auto"');
    expect(out).toContain("قميص كتان Linen Shirt");
  });

  it("renders the actions it is given inside the panel", () => {
    expect(html({ actions: <button>Save changes</button> })).toContain("<button>Save changes</button>");
  });

  describe("custom items in the change list", () => {
    const custom = (extra = {}) => customLine({ productName: "بطاقة هدية Gift card مع اسم طويل جداً لاختبار الالتفاف", ...extra });
    const withLines = (beforeLines: ReturnType<typeof line>[], afterLines: ReturnType<typeof line>[]) =>
      quote({ before: snapshot({ lines: beforeLines }), after: snapshot({ lines: afterLines }) });

    it("shows an added custom item with the badge, name, quantity × price and no SKU", () => {
      const out = html({ quote: withLines([line()], [line(), custom({ lineId: undefined, note: "wrap" })]) });
      expect(out).toContain("Added");
      expect(out).toContain('data-testid="custom-item-badge"');
      expect(out).toContain("Custom item");
      expect(out).toContain("بطاقة هدية Gift card");
      expect(out).toContain("1 × ");
      expect(out).toContain("Note: wrap");
      expect(out).not.toContain("(undefined)");
    });

    it("shows a removed custom item", () => {
      const out = html({ quote: withLines([line(), custom()], [line()]) });
      expect(out).toContain("Removed");
      expect(out).toContain('data-testid="custom-item-badge"');
    });

    it("says when a custom item's picture was added, replaced or removed", () => {
      const a = "https://shop.example.org/a.png";
      const b = "https://shop.example.org/b.png";
      const change = (from?: string, to?: string) => html({ quote: withLines([customLine({ imageUrl: from })], [customLine({ imageUrl: to })]) });
      expect(change(undefined, a)).toContain("Picture: added.");
      expect(change(a, b)).toContain("Picture: replaced.");
      expect(change(a, undefined)).toContain("Picture: removed.");
      expect(change(a, a)).not.toContain("Picture:");
      expect(html({ quote: withLines([line()], [line(), custom({ lineId: undefined, imageUrl: a })]) })).toContain("With a picture");
    });

    it("shows what changed on a custom item: name, description, quantity and price", () => {
      const out = html({ quote: withLines([customLine()], [customLine({ customName: { en: "Voucher" }, productName: "Voucher", variantDescription: "Two years", quantity: 2, unitPrice: "90.00" })]) });
      expect(out).toContain("Changed");
      expect(out).toContain("Name: بطاقة هدية → Voucher");
      expect(out).toContain("Description: Valid for one year → Two years");
      expect(out).toContain("Quantity: 1 → 2");
      expect(out).toContain("Unit price:");
      expect(out).not.toContain("Variant:");
    });
  });
});

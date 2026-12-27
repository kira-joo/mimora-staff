import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { InvoiceDocument } from "src/api/orders.endpoints";
import { StoreFormatProvider } from "src/common/format/store-format";
import { InvoiceBody } from "./invoice-document";

type Line = InvoiceDocument["lines"][number];

const line = (overrides: Partial<Line>): Line => ({
  lineNumber: 1,
  sku: "SKU-1",
  productName: "Linen Shirt",
  variantDescription: "Blue / M",
  quantity: 1,
  unitPrice: "100.00",
  discount: "0.00",
  lineTotal: "100.00",
  ...overrides,
});

function invoice(lines: Line[], payment: InvoiceDocument["payment"] = { method: "COD", status: "NOT_REQUIRED" }): InvoiceDocument {
  return {
    invoiceNumber: "INV-000001",
    orderNumber: "ORD-000001",
    issuedAt: "2026-03-01T10:00:00.000Z",
    placedAt: "2026-03-01T10:00:00.000Z",
    status: "ISSUED",
    billTo: { name: "Mona" },
    fulfilment: { mode: "PICKUP", pickupLocation: { name: "Store", address: "1 Nile St", phone: "555" } },
    lines,
    subtotal: "100.00",
    discount: "0.00",
    shipping: "0.00",
    tax: { mode: "ADDED", rate: 0, amount: "0.00" },
    total: "100.00",
    payment,
    refunds: { total: "0.00", entries: [] },
  };
}

const render = (doc: InvoiceDocument) =>
  renderToStaticMarkup(
    <StoreFormatProvider currency="EGP" timeZone="Africa/Cairo">
      <InvoiceBody invoice={doc} />
    </StoreFormatProvider>
  );

describe("InvoiceBody — line thumbnails", () => {
  it("renders the snapshot image uncropped and unstretched in a fixed box", () => {
    const html = render(invoice([line({ imageUrl: "https://img.test/shirt.jpg" })]));
    expect(html).toContain('src="https://img.test/shirt.jpg"');
    expect(html).toMatch(/<img[^>]*style="[^"]*object-fit:contain/);
    expect(html).toContain('alt=""');
    expect(html).toContain('loading="eager"');
    expect(html).toContain('class="line-thumb"');
    expect(html).not.toContain("invoice-line-thumb-placeholder");
  });

  it("renders a placeholder in the same box when the line has no image", () => {
    const html = render(invoice([line({})]));
    expect(html).not.toContain("<img");
    expect(html).toContain('data-testid="invoice-line-thumb"');
    expect(html).toContain('data-testid="invoice-line-thumb-placeholder"');
  });

  it("keeps every row's thumbnail box, loaded or not, and the Arabic name stays dir=auto", () => {
    const html = render(invoice([line({ imageUrl: "https://img.test/a.jpg" }), line({ lineNumber: 2, sku: "SKU-2", productName: "قميص كتان Linen", variantDescription: "أزرق / M" })]));
    expect((html.match(/class="line-thumb"/g) ?? []).length).toBe(2);
    expect((html.match(/<img/g) ?? []).length).toBe(1);
    expect(html).toContain('<span dir="auto" style="display:block;font-weight:500">قميص كتان Linen</span>');
  });

  it("states what was received and what remains, and never a deposit requirement", () => {
    const html = render(invoice([line({})], { method: "INSTAPAY", status: "PARTIALLY_PAID", policy: "DEPOSIT_50_V1", amountReceived: "50.00", remainingBalance: "50.00" }));
    expect(html).toContain("Amount received");
    expect(html).toContain("Remaining balance");
    expect(html).not.toMatch(/deposit required/i);
  });
});

describe("InvoiceBody — item notes", () => {
  it("prints an item note under the item name, dir=auto, only on the line that has one", () => {
    const html = render(invoice([line({ note: "بدون ورق هدايا\nno gift paper" }), line({ lineNumber: 2, sku: "SKU-2" })]));
    expect((html.match(/data-testid="invoice-line-note"/g) ?? []).length).toBe(1);
    expect(html).toContain("بدون ورق هدايا");
    expect(html).toContain("no gift paper");
    expect(html).toMatch(/dir="auto"[^>]*data-testid="invoice-line-note"/);
    expect(html.indexOf("Blue / M")).toBeLessThan(html.indexOf("بدون ورق هدايا"));
  });

  it("prints no note block when the line has none", () => {
    expect(render(invoice([line({})]))).not.toContain("invoice-line-note");
  });
});

describe("InvoiceBody — custom items", () => {
  const custom = line({ lineNumber: 2, kind: "CUSTOM", sku: undefined, productName: "بطاقة هدية مخصصة طويلة جداً Gift card مع نص طويل", variantDescription: "صالحة لعام", customName: { ar: "بطاقة هدية", en: "Gift card" }, imageUrl: undefined });

  it("prints the badge, a placeholder thumbnail, a dash for the SKU and the amounts like any line", () => {
    const html = render(invoice([line({}), custom]));
    expect(html).toContain('data-testid="print-custom-badge"');
    expect(html).toContain("Custom item");
    expect((html.match(/data-testid="invoice-line-thumb-placeholder"/g) ?? []).length).toBe(2);
    expect(html).not.toContain("undefined");
    expect(html).toMatch(/<td class="st-figure"[^>]*>—<\/td>/);
    expect(html).toContain("بطاقة هدية مخصصة طويلة جداً");
    expect(html).toContain('dir="auto"');
  });

  it("prints the picture staff gave a custom item, eagerly so it is on the paper", () => {
    const html = render(invoice([{ ...custom, imageUrl: "https://shop.example.org/card.png" }]));
    expect(html).toMatch(/<img[^>]*src="https:\/\/shop\.example\.org\/card\.png"[^>]*loading="eager"/);
    expect(html).not.toContain("invoice-line-thumb-placeholder");
    expect(html).toContain('data-testid="print-custom-badge"');
  });

  it("a catalogue-only invoice has no custom badge", () => {
    expect(render(invoice([line({})]))).not.toContain("print-custom-badge");
  });
});

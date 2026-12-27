import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { PackingSlipDocument } from "src/api/orders.endpoints";
import { StoreFormatProvider } from "src/common/format/store-format";
import { PackingSlipBody } from "./packing-slip-document";

type Line = PackingSlipDocument["lines"][number];
const line = (overrides: Partial<Line> = {}): Line => ({ lineNumber: 1, sku: "LIN-BLU-M", productName: "قميص كتان Linen Shirt", variantDescription: "أزرق / M", quantity: 2, ...overrides });

const slip = (overrides: Partial<PackingSlipDocument> = {}): PackingSlipDocument => ({
  orderNumber: "ORD-000042",
  placedAt: "2026-03-01T10:00:00.000Z",
  status: "CONFIRMED",
  mode: "DELIVERY",
  shipTo: { recipientName: "منى", phone: "+201001234567", addressLine1: "12 Nile St", city: "Giza", governorate: "Giza" },
  contact: { name: "منى Mona", phone: "+201001234567" },
  paymentMethod: "COD",
  lines: [line()],
  totalUnits: 2,
  ...overrides,
});

const render = (value: PackingSlipDocument) =>
  renderToStaticMarkup(
    <StoreFormatProvider currency="EGP" timeZone="Africa/Cairo">
      <PackingSlipBody slip={value} />
    </StoreFormatProvider>
  );

describe("PackingSlipBody", () => {
  it("shows each line's thumbnail in a fixed box, or a placeholder in the same box when there is no image", () => {
    const html = render(slip({ lines: [line({ imageUrl: "https://img.test/shirt.jpg" }), line({ lineNumber: 2, sku: "CAP-1", productName: "Cap", variantDescription: "" })], totalUnits: 3 }));
    expect((html.match(/class="line-thumb"/g) ?? []).length).toBe(2);
    expect((html.match(/<img/g) ?? []).length).toBe(1);
    expect(html).toContain('src="https://img.test/shirt.jpg"');
    expect(html).toContain('data-testid="invoice-line-thumb-placeholder"');
  });

  it("prints the item note on its line, dir=auto, in the same cell as the name", () => {
    const html = render(slip({ lines: [line({ note: "غلّفها بشكل منفصل\nwrap separately" })] }));
    expect(html).toContain('data-testid="slip-line-note"');
    expect(html).toContain("غلّفها بشكل منفصل");
    expect(html).toContain("wrap separately");
    expect(html.indexOf("أزرق / M")).toBeLessThan(html.indexOf("غلّفها"));
  });

  it("prints the gift message and the delivery instructions in their own boxed sections", () => {
    const html = render(slip({ giftMessage: "كل عام وأنتم بخير — Happy Eid", deliveryInstructions: "اتصل عند الباب\nBlue gate", giftWrap: true }));
    expect(html).toContain("Gift message");
    expect(html).toContain('data-testid="slip-gift-message"');
    expect(html).toContain("Happy Eid");
    expect(html).toContain("Delivery instructions");
    expect(html).toContain('data-testid="slip-delivery-instructions"');
    expect(html).toContain("Blue gate");
    expect(html).toMatch(/data-testid="slip-gift-message"/);
  });

  it("prints none of it when the order has none, and shows no prices", () => {
    const html = render(slip());
    expect(html).not.toContain("slip-line-note");
    expect(html).not.toContain("slip-gift-message");
    expect(html).not.toContain("slip-delivery-instructions");
    expect(html).not.toContain("EGP");
  });

  it("keeps the order notes and the packing facts it always had", () => {
    const html = render(slip({ notes: "leave with the neighbour" }));
    expect(html).toContain("Order notes");
    expect(html).toContain("leave with the neighbour");
    expect(html).toContain("Total units");
    expect(html).toContain("ORD-000042");
  });
});

describe("PackingSlipBody — custom items", () => {
  const custom = line({ lineNumber: 2, kind: "CUSTOM", sku: undefined, productName: "بطاقة هدية مخصصة طويلة جداً Gift card مع نص طويل", variantDescription: "", note: "wrap" });

  it("prints the badge, a placeholder thumbnail and no SKU, with the note and name intact", () => {
    const html = render(slip({ lines: [line({}), custom], totalUnits: 4 }));
    expect(html).toContain('data-testid="print-custom-badge"');
    expect(html).toContain("Custom item");
    expect(html).toContain('data-testid="invoice-line-thumb-placeholder"');
    expect(html).not.toContain("undefined");
    expect(html).toContain("بطاقة هدية مخصصة طويلة جداً");
    expect(html).toContain("wrap");
    expect(html).toMatch(/<td class="st-figure"[^>]*>—<\/td>/);
    expect(html).toContain('dir="auto"');
  });

  it("prints a custom item's picture so the packer can recognise it", () => {
    const html = render(slip({ lines: [{ ...custom, imageUrl: "https://shop.example.org/card.png" }] }));
    expect(html).toContain('src="https://shop.example.org/card.png"');
    expect(html).toContain('data-testid="print-custom-badge"');
  });

  it("a catalogue-only slip has no custom badge", () => {
    expect(render(slip())).not.toContain("print-custom-badge");
  });
});

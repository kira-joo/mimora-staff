import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { OrderLineItem } from "./order-line-item";

const render = (line: Parameters<typeof OrderLineItem>[0]["line"]) => renderToStaticMarkup(<OrderLineItem line={line} />);

describe("OrderLineItem", () => {
  it("links only the name to the staff product page and shows the image", () => {
    const html = render({ productId: "p1", imageUrl: "https://img.test/a.jpg", productName: "Linen Shirt", variantDescription: "Blue / M" });
    expect(html).toContain('href="/catalog/products/p1"');
    expect((html.match(/<a /g) ?? []).length).toBe(1);
    expect(html).toContain('src="https://img.test/a.jpg"');
    expect(html).toContain("object-contain");
    expect(html).toContain('dir="auto"');
  });

  it("renders a placeholder, same box, when there is no image", () => {
    const html = render({ productId: "p1", productName: "Linen Shirt", variantDescription: "" });
    expect(html).not.toContain("<img");
    expect(html).toContain('data-testid="line-thumb"');
    expect(html).toContain("width:48px");
  });

  it("shows no link for a deleted product but keeps the name", () => {
    const html = render({ productName: "قميص كتان Linen", variantDescription: "أزرق / M" });
    expect(html).not.toContain("<a ");
    expect(html).not.toContain("<img");
    expect(html).toContain("قميص كتان Linen");
  });

  it("a custom item gets the badge and a neutral placeholder when it has no picture, never a link, and keeps a long mixed Arabic name", () => {
    const html = render({ kind: "CUSTOM", productName: "بطاقة هدية مخصصة طويلة جداً Gift card for a very long occasion", variantDescription: "صالحة لمدة عام" });
    expect(html).toContain('data-testid="custom-item-badge"');
    expect(html).toContain("Custom item");
    expect(html).toContain('data-testid="line-thumb-custom"');
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<a ");
    expect(html).toContain('dir="auto"');
    expect(html).toContain("بطاقة هدية مخصصة طويلة جداً");
  });

  it("a custom item shows the picture staff gave it, badge kept, and tells its host nothing about this page", () => {
    const html = render({ kind: "CUSTOM", imageUrl: "https://shop.example.org/card.png", productName: "Gift card", variantDescription: "" });
    expect(html).toContain('src="https://shop.example.org/card.png"');
    expect(html).toContain('referrerPolicy="no-referrer"');
    expect(html).toContain('data-testid="custom-item-badge"');
    expect(html).not.toContain('data-testid="line-thumb-custom"');
  });

  it("a custom item never links even if a product id were present", () => {
    expect(render({ kind: "CUSTOM", productId: "p1", productName: "X", variantDescription: "" })).not.toContain("<a ");
  });
});

import { AuthUserProvider } from "@kira-joo/frontend-toolkit-core";
import { DialogProvider } from "@kira-joo/frontend-toolkit-tailwind/dialog";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { CustomPermission } from "src/common/authorization/authorization-registry";
import { DIALOG_LABELS } from "src/common/config/dialog-labels.constant";
import { StoreFormatProvider } from "src/common/format/store-format";
import { customLine, editable, line, payment } from "./admin-edit-fixtures";
import { AdminOrderEditor } from "./admin-order-editor";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }), usePathname: () => "/orders/x/edit" }));

const render = (order = editable(), permissions: string[] = []) =>
  renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <AuthUserProvider user={{ _id: "u1", roles: [{ name: "Staff", grantsAll: false, permissions }] }}>
        <DialogProvider labels={DIALOG_LABELS}>
          <StoreFormatProvider currency="EGP" timeZone="Africa/Cairo">
            <AdminOrderEditor editable={order} onReload={async () => undefined} />
          </StoreFormatProvider>
        </DialogProvider>
      </AuthUserProvider>
    </QueryClientProvider>
  );

describe("AdminOrderEditor — the order fixture", () => {
  const html = render();

  it("renders every section with its heading", () => {
    for (const heading of ["Items (2)", "Gift wrap", "Customer and contact", "Fulfilment", "Discount", "Gift message and notes", "Reason for change", "Summary of changes"]) {
      expect(html).toContain(heading);
    }
  });

  it("shows each line with its thumbnail, a dir=auto name, quantity stepper, price override toggle, note and remove", () => {
    expect(html).toContain("قميص كتان Linen Shirt");
    expect(html).toContain('src="https://img.test/shirt.jpg"');
    expect(html).toContain('data-testid="line-thumb"');
    expect(html).toContain("Increase quantity of قميص كتان Linen Shirt");
    expect(html).toContain("Decrease quantity of Cap");
    expect(html).toContain("Remove Cap");
    expect(html).toContain("Set the unit price by hand");
    expect(html).toContain("Item note");
    expect(html).toContain("Catalogue price");
    expect(html).toContain("Change variant");
    expect(html).toContain('dir="auto"');
  });

  it("offers the product search and shows both order and payment status", () => {
    expect(html).toContain("Add a product");
    expect(html).toContain("Search products by name");
    expect(html).toContain("Placed");
    expect(html).toContain("Partially paid");
  });

  it("starts with review available only after a change: Save is disabled before any review", () => {
    expect(html).toContain("Review changes");
    expect(html).toMatch(/<button[^>]*disabled[^>]*>[^<]*(<[^>]*>)*Save changes/);
    expect(html).toContain("No changes yet.");
  });

  it("fulfilment: delivery with mode switch, zone select, address form, fee override and instructions", () => {
    expect(html).toContain("How the customer receives the order");
    expect(html).toContain("Delivery zone");
    expect(html).toContain("Delivery address");
    expect(html).toContain("Recipient name");
    expect(html).toContain("Set the delivery fee by hand");
    expect(html).toContain("Delivery instructions");
    expect(html).not.toContain("Pickup location");
  });

  it("chooses the zone and the pickup location with the console's own select, never the browser's native one", () => {
    const pickup = editable();
    pickup.draft.fulfilment = { mode: "PICKUP", pickupLocationId: "loc-1" };
    for (const [out, label, option] of [[html, "Delivery zone", "Giza"], [render(pickup), "Pickup location", "Zamalek Studio"]] as const) {
      const id = new RegExp(`<label for="([^"]+)"[^>]*>${label}`).exec(out)?.[1];
      expect(id, label).toBeDefined();
      expect(out).toMatch(new RegExp(`<button[^>]*role="combobox"[^>]*id="${id}"`));
      expect(out).not.toMatch(new RegExp(`<option[^>]*>${option}`));
    }
  });

  it("a custom delivery opens with its name, its fee and the governorate to edit, and without the by-hand fee switch", () => {
    const o = editable();
    delete o.draft.fulfilment.zoneId;
    Object.assign(o.draft.fulfilment, { customZone: "Uber", shippingFeeOverride: "140.00" });
    o.current.fulfilment = { ...o.current.fulfilment, zoneId: undefined, zone: "Uber", zoneCustom: true };
    const out = render(o);
    expect(out).toContain("Custom (type a name and fee)");
    expect(out).toContain('value="Uber"');
    expect(out).toContain('value="140.00"');
    expect(out).toMatch(/<label[^>]*>Governorate/);
    expect(out).not.toContain("Set the delivery fee by hand");
    expect(html).not.toContain("Custom delivery name");
    expect(html).not.toMatch(/<label[^>]*>Governorate/);
  });

  it("shows no mode switch when the status cannot change mode, and says why", () => {
    const out = render(editable({ modeChangeAllowed: false, status: "SHIPPED", stockAdjusts: false }));
    expect(out).not.toContain("How the customer receives the order");
    expect(out).toContain("cannot change once the order is in this status");
  });

  it("an order whose status holds no stock gets the informational note: no stock movement, no money charged or refunded", () => {
    const out = render(editable({ status: "DELIVERED", stockAdjusts: false }));
    expect(out).toContain('data-testid="status-note"');
    expect(out).toContain("Delivered");
    expect(out).toMatch(/stock will not be adjusted, no money is charged or refunded/);
    expect(html).not.toContain('data-testid="status-note"');
  });

  it("a cancelled order can still be edited", () => {
    const out = render(editable({ status: "CANCELLED", stockAdjusts: false }));
    expect(out).toContain("Cancelled");
    expect(out).toContain("Review changes");
  });

  it("gift wrap unavailable and not on the order: the toggle is disabled and says why", () => {
    const o = editable();
    o.options.giftWrap = { available: false };
    const out = render(o);
    expect(out).toContain("not offering gift wrap");
  });

  it("an existing hand-set price shows the marker and an open price field", () => {
    const o = editable();
    o.current.lines[0].priceOverridden = true;
    o.current.lines[0].unitPrice = "80.00";
    const out = render(o);
    expect(out).toContain("Price set by staff");
    expect(out).toContain('value="80.00"');
  });
});

describe("AdminOrderEditor — custom items", () => {
  const withCustom = () =>
    editable({
      current: { ...editable().current, lines: [line(), customLine({ productName: "بطاقة هدية Gift card طويلة جداً" })] },
      draft: {
        ...editable().draft,
        lines: [
          { lineId: "line-1", variantId: "var-1", quantity: 2, note: "" },
          { kind: "CUSTOM", lineId: "line-custom", name: { en: "Gift card", ar: "بطاقة هدية" }, unitPrice: "100.00", quantity: 1, description: "Valid for one year", note: "wrap" },
        ],
      },
    });

  it("offers Add custom item next to Add a product", () => {
    const out = render();
    expect(out).toContain("Add a product");
    expect(out).toContain("Add a custom item");
    expect(out).toContain("Add custom item");
  });

  it("renders a custom line badged, with editable names (Arabic rtl), price, quantity, description and note, and none of the catalogue controls", () => {
    const out = render(withCustom());
    expect(out).toContain("Items (2)");
    expect(out).toContain('data-testid="custom-line-editor"');
    expect(out).toContain('data-testid="custom-item-badge"');
    expect(out).toContain("Custom item");
    expect(out).toContain('data-testid="line-thumb-custom"');
    expect(out).toContain("Name (English)");
    expect(out).toContain("Name (Arabic)");
    expect(out).toContain('dir="rtl"');
    expect(out).toContain('value="Gift card"');
    expect(out).toContain('value="بطاقة هدية"');
    expect(out).toContain('value="100.00"');
    expect(out).toContain("Valid for one year");
    expect(out).toContain("Remove Gift card · بطاقة هدية");
    expect(out).toContain("Increase quantity of Gift card");
  });

  const withPicture = (image?: { url: string; publicId?: string }) => {
    const o = withCustom();
    o.draft.lines[1] = { ...o.draft.lines[1], image } as (typeof o.draft.lines)[number];
    return render(o);
  };
  const customPartOf = (out: string) => out.slice(out.indexOf('data-testid="custom-line-editor"'), out.indexOf("Add a product"));

  it("offers a custom item both ways to give it a picture, the link first", () => {
    const part = customPartOf(withPicture());
    expect(part).toContain('data-testid="custom-image-field"');
    expect(part).toContain("Upload image");
    expect(part).toMatch(/<input[^>]*type="radio"[^>]*checked=""[^>]*value="link"/);
    expect(part).toContain("not saved to our storage");
    expect(part).not.toContain("<img");
  });

  it("shows a linked picture with its link to edit, and an uploaded one with Replace and Remove", () => {
    const linked = customPartOf(withPicture({ url: "https://shop.example.org/card.png" }));
    expect(linked).toContain('value="https://shop.example.org/card.png"');
    expect(linked).toContain('src="https://shop.example.org/card.png"');
    const uploaded = customPartOf(withPicture({ url: "https://res.example/mimora/store/order-items/a.png", publicId: "mimora/store/order-items/a" }));
    expect(uploaded).toContain('src="https://res.example/mimora/store/order-items/a.png"');
    expect(uploaded).toContain("Replace");
    expect(uploaded).toMatch(/<input[^>]*type="radio"[^>]*checked=""[^>]*value="upload"/);
  });

  it("a custom line has no SKU, no variant change, no catalogue price and no price-override toggle of its own", () => {
    const out = render(withCustom());
    const customPart = out.slice(out.indexOf('data-testid="custom-line-editor"'), out.indexOf("Add a product"));
    expect(customPart).not.toContain("Change variant");
    expect(customPart).not.toContain("Catalogue price");
    expect(customPart).not.toContain("Set the unit price by hand");
    expect(customPart).not.toContain("SKU");
  });
});

describe("AdminOrderEditor — recording a payment", () => {
  const verify = [CustomPermission.PAYMENT_VERIFY];
  const at = (paymentStatus: string) => editable({ policy: "DEPOSIT_50_V1", paymentStatus, payment: payment({ paymentStatus }) });

  it("offers Record payment while money is owed, to staff who can verify payments", () => {
    expect(render(at("AWAITING_PAYMENT"), verify)).toContain("Record payment");
    expect(render(at("PARTIALLY_PAID"), verify)).toContain("Record payment");
    expect(render(at("AWAITING_PAYMENT"))).not.toContain("Record payment");
    expect(render(at("VERIFIED"), verify)).not.toContain("Record payment");
  });

  it("sends staff to the order page while a receipt waits for review", () => {
    const html = render(at("SUBMITTED"), verify);
    expect(html).not.toContain("Record payment");
    expect(html).toContain("A receipt is waiting for review");
  });
});

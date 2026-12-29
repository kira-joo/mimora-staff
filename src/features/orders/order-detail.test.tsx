import { AuthUserProvider } from "@kira-joo/frontend-toolkit-core";
import { DialogProvider } from "@kira-joo/frontend-toolkit-tailwind/dialog";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { OrderDetail } from "src/api/orders.endpoints";
import { DIALOG_LABELS } from "src/common/config/dialog-labels.constant";
import { CustomPermission } from "src/common/authorization/authorization-registry";
import { StoreFormatProvider } from "src/common/format/store-format";
import { OrderRecord } from "./order-detail";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }), usePathname: () => "/orders/o1" }));

function order(overrides: Partial<OrderDetail> = {}): OrderDetail {
  return {
    _id: "o1",
    orderNumber: "ORD-000042",
    placedAt: "2026-03-01T10:00:00.000Z",
    status: "PLACED",
    customerId: "c1",
    guestName: "منى Mona",
    lines: [
      { lineNumber: 1, variantId: "v1", productId: "p1", sku: "LIN-BLU-M", productName: "قميص كتان Linen Shirt", variantDescription: "أزرق / M", quantity: 2, unitPrice: "80.00", lineTotal: "160.00", note: "لا تضع شريط لاصق\nNo tape please", priceOverridden: true },
      { lineNumber: 2, variantId: "v2", sku: "CAP-1", productName: "Cap", variantDescription: "Black", quantity: 1, unitPrice: "50.00", lineTotal: "50.00" },
    ],
    subtotal: "210.00",
    discount: "20.00",
    tax: "0.00",
    total: "230.00",
    refundedTotal: "0.00",
    fulfilment: {
      mode: "DELIVERY", fee: "40.00", zone: "Giza", dispatchBy: "2026-03-02T10:00:00.000Z",
      addressSnapshot: { recipientName: "منى", phone: "+201001234567", addressLine1: "12 Nile St", city: "Giza", governorate: "Giza" },
      deliveryInstructions: "اتصل قبل الوصول — البوابة الزرقاء",
    },
    payment: { method: "COD", status: "NOT_REQUIRED" },
    timeline: [],
    carriers: [],
    ...overrides,
  };
}

const staff = (permissions: string[]) => ({ _id: "u1", roles: [{ name: "Staff", grantsAll: false, permissions }] });

const render = (value: OrderDetail, permissions: string[] = []) =>
  renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <AuthUserProvider user={staff(permissions)}>
        <DialogProvider labels={DIALOG_LABELS}>
          <StoreFormatProvider currency="EGP" timeZone="Africa/Cairo">
            <OrderRecord order={value} onChanged={() => undefined} />
          </StoreFormatProvider>
        </DialogProvider>
      </AuthUserProvider>
    </QueryClientProvider>
  );

describe("OrderRecord — what the order editor can set", () => {
  const html = render(order({ giftMessage: "كل عام وأنتم بخير\nHappy birthday", manualDiscount: { amount: "20.00", reason: "price match" }, notes: "leave at the door" }));

  it("shows the item note under its line, dir=auto, with line breaks kept", () => {
    expect(html).toContain('data-testid="line-note"');
    expect(html).toContain("لا تضع شريط لاصق");
    expect(html).toContain("No tape please");
    expect(html).toMatch(/data-testid="line-note"[^>]*dir="auto"|dir="auto"[^>]*data-testid="line-note"/);
  });

  it("marks only the hand-priced line 'Price set by staff'", () => {
    expect((html.match(/data-testid="price-by-staff"/g) ?? []).length).toBe(1);
    expect(html).toContain("Price set by staff");
  });

  it("shows the gift message and the delivery instructions", () => {
    expect(html).toContain("Gift message");
    expect(html).toContain('data-testid="gift-message"');
    expect(html).toContain("Happy birthday");
    expect(html).toContain('data-testid="delivery-instructions"');
    expect(html).toContain("اتصل قبل الوصول — البوابة الزرقاء");
  });

  it("shows a manual discount with its reason instead of a promotion", () => {
    expect(html).toContain("(manual");
    expect(html).toContain('data-testid="manual-discount-reason"');
    expect(html).toContain("price match");
  });

  it("links to the editor page for staff who can edit orders, and opens no dialog", () => {
    const withEdit = render(order(), [CustomPermission.ORDER_EDIT]);
    expect(withEdit).toMatch(/<a[^>]*href="\/orders\/o1\/edit"[^>]*>[\s\S]*Edit order/);
    expect(withEdit).not.toContain("Edit Order");
  });

  it("hides the link without Order.edit", () => {
    expect(render(order(), [])).not.toContain("/orders/o1/edit");
  });

  it("shows none of it on an order without those fields", () => {
    const plain = render(order({ lines: [order().lines[1]], discount: "0.00", fulfilment: { ...order().fulfilment, deliveryInstructions: undefined } }));
    expect(plain).not.toContain('data-testid="line-note"');
    expect(plain).not.toContain('data-testid="price-by-staff"');
    expect(plain).not.toContain('data-testid="gift-message"');
    expect(plain).not.toContain('data-testid="delivery-instructions"');
    expect(plain).not.toContain("(manual");
  });
});

describe("OrderRecord — custom items", () => {
  const base = order();
  const html = render(
    order({
      lines: [
        ...base.lines,
        { lineNumber: 3, kind: "CUSTOM", productName: "بطاقة هدية مخصصة طويلة جداً Gift card", variantDescription: "صالحة لعام", quantity: 1, unitPrice: "100.00", lineTotal: "100.00", priceOverridden: true },
      ],
    })
  );

  it("shows the badge, a placeholder and a dash for the SKU, and counts the line", () => {
    expect(html).toContain("Items (3)");
    expect(html).toContain('data-testid="custom-item-badge"');
    expect(html).toContain('data-testid="line-thumb-custom"');
    expect(html).toContain("No SKU (custom item)");
    expect(html).toContain("بطاقة هدية مخصصة طويلة جداً");
    expect(html).not.toContain("undefined");
  });

  it("does not mark a custom item's price as 'set by staff' (that is what a custom item is) while a catalogue override still is", () => {
    expect((html.match(/data-testid="price-by-staff"/g) ?? []).length).toBe(1);
  });
});

describe("OrderRecord — a payment without a receipt", () => {
  const policy = (payment: Partial<OrderDetail["payment"]>) =>
    order({ total: "450.00", payment: { method: "INSTAPAY", policy: "DEPOSIT_50_V1", status: "AWAITING_PAYMENT", amountReceived: "0.00", remainingBalance: "450.00", overpaid: "0.00", proofs: [], ...payment } });
  const verify = [CustomPermission.PAYMENT_VERIFY];

  it("offers Record payment while money is owed and no receipt is waiting", () => {
    expect(render(policy({}), verify)).toContain("Record payment");
    expect(render(policy({ status: "PARTIALLY_PAID", amountReceived: "200.00", remainingBalance: "250.00" }), verify)).toContain("Record payment");
    expect(render(policy({ status: "REJECTED" }), verify)).toContain("Record payment");
  });

  it("does not offer it without Payment.verify, on a paid or cancelled order, or while a receipt waits — then it is Verify payment", () => {
    expect(render(policy({}))).not.toContain("Record payment");
    expect(render(policy({ status: "VERIFIED", amountReceived: "450.00", remainingBalance: "0.00" }), verify)).not.toContain("Record payment");
    expect(render({ ...policy({}), status: "CANCELLED" }, verify)).not.toContain("Record payment");
    const waiting = render(policy({ status: "SUBMITTED", proofs: [{ proofId: "p1", status: "SUBMITTED", submittedAt: "2026-03-01T11:00:00.000Z", amountClaimed: "450.00" }] }), verify);
    expect(waiting).not.toContain("Record payment");
    expect(waiting).toContain("Verify payment");
  });

  it("a recorded cash payment says how it was paid, who recorded it and the note — with no broken file link", () => {
    const row = { proofId: "p1", status: "VERIFIED" as const, submittedAt: "2026-03-01T11:00:00.000Z", amountVerified: "450.00", reviewedAt: "2026-03-01T11:00:00.000Z", source: "STAFF" as const, method: "CASH", note: "استلمها أحمد" };
    const html = render({
      ...policy({ status: "VERIFIED", amountReceived: "450.00", remainingBalance: "0.00", proofs: [row] }),
      paymentProofs: [{ ...row, reviewedByName: "Mona" }],
      timeline: [{ type: "PAYMENT_VERIFIED", at: "2026-03-01T11:00:00.000Z", actorType: "STAFF", actorName: "Mona", metadata: { source: "STAFF", method: "CASH", amountVerified: "450.00" } }],
    }, verify);
    expect(html).toContain("Cash · recorded by staff, no receipt");
    expect(html).toContain("استلمها أحمد");
    expect(html).toContain("Recorded ");
    expect(html).toMatch(/Cash · EGP\s450\.00 · no receipt/);
    expect(html).not.toContain("can&#x27;t be opened");
    expect(html).not.toContain("Open undefined");
  });
});

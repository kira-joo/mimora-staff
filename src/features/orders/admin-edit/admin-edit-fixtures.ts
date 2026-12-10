import type { AdminEditQuote, AdminEditableOrder, OrderSnapshot, PaymentPicture, SnapshotLine } from "src/api/order-admin-edit.endpoints";

/* Shared fixtures for the editor's tests: a realistic order in wire shape (money as decimal strings, Arabic content included). */

export const line = (overrides: Partial<SnapshotLine> = {}): SnapshotLine => ({
  lineId: "line-1",
  kind: "CATALOG",
  variantId: "var-1",
  productId: "prod-1",
  sku: "LIN-BLU-M",
  productName: "قميص كتان Linen Shirt",
  variantDescription: "أزرق / M",
  imageUrl: "https://img.test/shirt.jpg",
  quantity: 2,
  unitPrice: "100.00",
  catalogUnitPrice: "100.00",
  priceOverridden: false,
  lineDiscount: "0.00",
  lineTotal: "200.00",
  ...overrides,
});

/** A staff-added custom item as the server snapshots it: no variant, SKU, product or image; the name is resolved and also kept per language. */
export const customLine = (overrides: Partial<SnapshotLine> = {}): SnapshotLine => ({
  lineId: "line-custom",
  kind: "CUSTOM",
  customName: { en: "Gift card", ar: "بطاقة هدية" },
  productName: "بطاقة هدية",
  variantDescription: "Valid for one year",
  quantity: 1,
  unitPrice: "100.00",
  priceOverridden: true,
  lineDiscount: "0.00",
  lineTotal: "100.00",
  ...overrides,
});

export const snapshot = (overrides: Partial<OrderSnapshot> = {}): OrderSnapshot => ({
  lines: [line(), line({ lineId: "line-2", variantId: "var-2", productId: "prod-2", sku: "CAP-1", productName: "Cap", variantDescription: "Black", imageUrl: undefined, quantity: 1, unitPrice: "50.00", catalogUnitPrice: "50.00", lineTotal: "50.00" })],
  subtotal: "250.00",
  discount: "0.00",
  discountSource: { kind: "NONE" },
  shippingFee: "40.00",
  shippingFeeOverridden: false,
  giftWrap: null,
  tax: "0.00",
  taxMode: "INCLUDED",
  total: "290.00",
  contact: { name: "منى Mona", phone: "+201001234567", email: "mona@example.com" },
  fulfilment: {
    mode: "DELIVERY",
    address: { recipientName: "منى Mona", phone: "+201001234567", addressLine1: "١٢ شارع النيل", city: "Giza", governorate: "Giza" },
    zoneId: "zone-giza",
    zone: "Giza",
  },
  notes: "",
  ...overrides,
});

export const payment = (overrides: Partial<PaymentPicture> = {}): PaymentPicture => ({
  paymentStatus: "PARTIALLY_PAID",
  amountReceived: "100.00",
  refundedTotal: "0.00",
  remainingBalance: "190.00",
  overpaid: "0.00",
  ...overrides,
});

export const editable = (overrides: Partial<AdminEditableOrder> = {}): AdminEditableOrder => {
  const current = snapshot();
  return {
    revision: "a".repeat(64),
    orderId: "507f1f77bcf86cd799439011",
    orderNumber: "ORD-000042",
    status: "PLACED",
    locale: "ar",
    paymentMethod: "INSTAPAY",
    paymentStatus: "PARTIALLY_PAID",
    policy: "DEPOSIT_50_V1",
    stockAdjusts: true,
    modeChangeAllowed: true,
    draft: {
      lines: [
        { lineId: "line-1", variantId: "var-1", quantity: 2, note: "" },
        { lineId: "line-2", variantId: "var-2", quantity: 1, note: "" },
      ],
      contact: { name: "منى Mona", phone: "+201001234567", email: "mona@example.com" },
      fulfilment: {
        mode: "DELIVERY",
        address: current.fulfilment.address,
        zoneId: "zone-giza",
        shippingFeeOverride: null,
        deliveryInstructions: "",
      },
      giftWrap: null,
      discount: { kind: "KEEP" },
      giftMessage: "",
      notes: "",
    },
    current,
    options: {
      modes: ["DELIVERY", "PICKUP"],
      byZone: true,
      zones: [{ id: "zone-giza", name: "Giza" }, { id: "zone-cairo", name: "Cairo" }],
      pickupLocations: [{ id: "loc-1", name: "Zamalek Studio", address: "5 Brazil St" }],
      giftWrap: { available: true, unitFee: "25.00" },
    },
    payment: payment(),
    ...overrides,
  };
};

export const quote = (overrides: Partial<AdminEditQuote> = {}): AdminEditQuote => {
  const before = snapshot();
  const after = snapshot({
    lines: [line({ quantity: 3, lineTotal: "300.00" }), before.lines[1]],
    subtotal: "350.00",
    total: "390.00",
  });
  return {
    before,
    after,
    totalChange: "100.00",
    payment: { before: payment(), after: payment({ remainingBalance: "290.00" }) },
    stock: { adjusts: true, movements: [{ variantId: "var-1", sku: "LIN-BLU-M", delta: -1 }] },
    warnings: [],
    digest: "b".repeat(64),
    ...overrides,
  };
};

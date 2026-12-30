import type { OrderStatus } from "../../../engines/order-state/order-state.types";

/**
 * The wire types of the Admin Order Editor (`/api/admin/orders/:id/admin-edit`). Money is always a decimal string
 * ("123.00"). The shapes are the contract the Staff console is built against — change them only together with it.
 */
export interface DraftCatalogLine {
  /** Absent means a catalog line (backward compatible with the first editor wire). */
  kind?: "CATALOG";
  /** The existing order line's id; omitted for a line the edit adds. It must refer to a catalog line. */
  lineId?: string;
  variantId: string;
  quantity: number;
  /** A manual price. Omitted: an existing line of the same variant keeps its snapshot price; a new line or a changed variant takes the catalog price. */
  unitPrice?: string;
  /** Omitted keeps the line's note, "" clears it. */
  note?: string;
}

/** A custom item's picture: a direct link (`url` alone, stored as given and never copied) or an upload (`url` and `publicId` from `/api/admin/media/order-item-images`). */
export interface DraftLineImage {
  url: string;
  publicId?: string;
}

/** A staff-added item that is not a catalog product. No variant, SKU or cost; it never moves stock. */
export interface DraftCustomLine {
  kind: "CUSTOM";
  /** The existing custom line's id; omitted for a line the edit adds. It must refer to a custom line of this order. */
  lineId?: string;
  /** At least one of ar/en is non-blank (each at most 200 characters). */
  name: { ar?: string; en?: string };
  /** Required; "0.00" is allowed. */
  unitPrice: string;
  /** 1..999. */
  quantity: number;
  /** At most 500 characters. Omitted keeps the stored description of an existing line, "" clears it. */
  description?: string;
  /** At most 500 characters. Omitted keeps the line's note, "" clears it. */
  note?: string;
  /** Omitted keeps the line's picture, `null` removes it. */
  image?: DraftLineImage | null;
}

export type DraftLine = DraftCatalogLine | DraftCustomLine;

export interface DraftAddress {
  recipientName: string;
  phone: string;
  addressLine1: string;
  addressLine2?: string;
  city: string;
  governorate: string;
  postalCode?: string;
}

export type DraftDiscount = { kind: "KEEP" } | { kind: "NONE" } | { kind: "PROMOTION"; code: string } | { kind: "MANUAL"; amount: string; reason?: string };

export interface DraftContact {
  name?: string;
  phone?: string;
  email?: string;
}

export interface AdminOrderDraft {
  lines: DraftLine[];
  contact: DraftContact;
  fulfilment: {
    mode: "DELIVERY" | "PICKUP";
    address?: DraftAddress;
    zoneId?: string;
    /** A delivery staff typed for this order alone ("Uber", an unlisted governorate), instead of `zoneId`. `shippingFeeOverride` is then required. */
    customZone?: string;
    pickupLocationId?: string;
    shippingFeeOverride?: string | null;
    deliveryInstructions?: string;
  };
  giftWrap?: { quantity: number; unitFeeOverride?: string } | null;
  discount?: DraftDiscount;
  giftMessage?: string;
  notes?: string;
}

export interface SnapshotLine {
  lineId?: string;
  /** "CUSTOM" for a staff-added item: then `variantId`, `sku`, `productId` and `catalogUnitPrice` are absent, and `imageUrl` is the picture staff gave it, if any. */
  kind: "CATALOG" | "CUSTOM";
  /** A custom line's name per language, as staff typed it (`productName` is the one resolved in the order's locale). */
  customName?: { ar?: string; en?: string };
  variantId?: string;
  productId?: string;
  sku?: string;
  productName: string;
  variantDescription: string;
  imageUrl?: string;
  quantity: number;
  unitPrice: string;
  catalogUnitPrice?: string;
  priceOverridden: boolean;
  lineDiscount: string;
  lineTotal: string;
  note?: string;
}

export type DiscountSource = { kind: "NONE" } | { kind: "PROMOTION"; code: string } | { kind: "MANUAL"; reason?: string };

export interface OrderSnapshot {
  lines: SnapshotLine[];
  subtotal: string;
  discount: string;
  discountSource: DiscountSource;
  shippingFee: string;
  shippingFeeOverridden: boolean;
  giftWrap: { quantity: number; unitFee: string; fee: string } | null;
  tax: string;
  taxMode: "INCLUDED" | "ADDED";
  total: string;
  contact: DraftContact;
  fulfilment: {
    mode: "DELIVERY" | "PICKUP";
    address?: DraftAddress;
    zoneId?: string;
    zone?: string;
    /** `zone` was typed by staff for this order; it is not one of the store's zones. */
    zoneCustom?: boolean;
    pickupLocation?: { id?: string; name: string; address: string; phone: string };
    deliveryInstructions?: string;
  };
  giftMessage?: string;
  notes: string;
}

export interface PaymentPicture {
  paymentStatus: string;
  amountReceived: string;
  refundedTotal: string;
  remainingBalance: string;
  overpaid: string;
}

export interface AdminEditableOrder {
  revision: string;
  orderId: string;
  orderNumber: string;
  status: OrderStatus;
  locale: "ar" | "en";
  paymentMethod: string;
  paymentStatus: string;
  policy?: string;
  stockAdjusts: boolean;
  modeChangeAllowed: boolean;
  draft: AdminOrderDraft;
  current: OrderSnapshot;
  options: {
    modes: ("DELIVERY" | "PICKUP")[];
    byZone: boolean;
    zones: { id: string; name: string }[];
    pickupLocations: { id: string; name: string; address: string }[];
    giftWrap: { available: boolean; unitFee?: string };
  };
  payment?: PaymentPicture;
}

export interface StockMovementQuote {
  variantId: string;
  sku: string;
  /** Negative reserves stock for the order, positive releases it. */
  delta: number;
}

export interface AdminEditQuote {
  before: OrderSnapshot;
  after: OrderSnapshot;
  totalChange: string;
  payment?: { before: PaymentPicture; after: PaymentPicture };
  stock: { adjusts: boolean; note?: string; movements: StockMovementQuote[] };
  warnings: string[];
  digest: string;
}

export interface AdminEditResult {
  orderId: string;
  orderNumber: string;
  total: string;
  stockAdjusted: boolean;
  payment?: PaymentPicture;
}

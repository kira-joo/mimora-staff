import type { OrderLineSchema, OrderSchema } from "../../commerce/order.schema";

/**
 * The packing slip: what goes in the box, and where the box goes — and nothing about money.
 *
 * A packing slip travels with the parcel, and the person reading it is a packer or a courier, sometimes not the
 * person who ordered (a gift sent to a recipient). So it carries NO price, discount, tax, total or payment amount.
 * It does carry the payment METHOD, because a courier carrying a cash-on-delivery parcel must know to collect — and
 * the method says so without a figure.
 *
 * Built from the order's own snapshots, like the invoice: a renamed product never changes a slip reprinted later.
 */
export interface PackingSlipView {
  orderNumber: string;
  placedAt: Date;
  status: OrderSchema["status"];
  mode: "DELIVERY" | "PICKUP";
  /** `DELIVERY`: who and where. */
  shipTo?: { recipientName: string; phone: string; addressLine1: string; addressLine2?: string; city: string; governorate: string; postalCode?: string; zone?: string };
  /** `PICKUP`: where the customer will collect, and who is collecting. */
  pickup?: { name: string; address: string; phone: string };
  /** Who to call about the order — guest contact, else the delivery recipient. */
  contact: { name?: string; phone?: string };
  dispatchBy?: Date;
  promisedWindow?: { from: Date; to: Date };
  paymentMethod: string;
  lines: Array<{ lineNumber: number; /** `"CUSTOM"` for a staff-added item (no SKU; `imageUrl` only when staff gave it one); absent for catalog lines. */ kind?: "CUSTOM"; customName?: { ar?: string; en?: string }; sku: string; productName: string; variantDescription: string; quantity: number; imageUrl?: string; /** The note staff attached to this item. */ note?: string }>;
  totalUnits: number;
  /** The customer's checkout note — a packer needs "gift, no price tag" and "leave with the neighbour". */
  notes?: string;
  /** The customer chose gift box & wrapping — the packer must wrap this order. */
  giftWrap?: boolean;
  /** The message that goes with the gift. */
  giftMessage?: string;
  /** Staff-written delivery instructions for the courier. */
  deliveryInstructions?: string;
}

export interface PackingSlipSource {
  order: Pick<OrderSchema, "orderNumber" | "placedAt" | "status" | "guestName" | "guestPhone" | "fulfilment" | "payment" | "notes" | "giftWrap" | "giftMessage">;
  lines: ReadonlyArray<Pick<OrderLineSchema, "lineNumber" | "sku" | "productName" | "variantDescription" | "quantity"> & Partial<Pick<OrderLineSchema, "kind" | "customName">> & { imageUrl?: string; note?: string }>;
  /** Fallback thumbnails (by line number) for lines with no `imageUrl` snapshot of their own — the line's snapshot always wins. */
  lineImages?: ReadonlyMap<number, string>;
}

export function buildPackingSlip({ order, lines, lineImages }: PackingSlipSource): PackingSlipView {
  const address = order.fulfilment.addressSnapshot;
  const sorted = [...lines].sort((a, b) => a.lineNumber - b.lineNumber);

  return {
    orderNumber: order.orderNumber,
    placedAt: order.placedAt,
    status: order.status,
    mode: order.fulfilment.mode,
    ...(order.fulfilment.mode === "DELIVERY" && address ? { shipTo: { ...address, zone: order.fulfilment.zone } } : {}),
    ...(order.fulfilment.mode === "PICKUP" && order.fulfilment.pickupLocationSnapshot ? { pickup: order.fulfilment.pickupLocationSnapshot } : {}),
    contact: { name: order.guestName ?? address?.recipientName, phone: order.guestPhone ?? address?.phone },
    dispatchBy: order.fulfilment.dispatchBy,
    promisedWindow: order.fulfilment.promisedWindow,
    paymentMethod: order.payment.method,
    lines: sorted.map((line) => {
      const custom = line.kind === "CUSTOM";
      const imageUrl = line.imageUrl || (custom ? undefined : lineImages?.get(line.lineNumber));
      return {
        lineNumber: line.lineNumber, ...(custom ? { kind: "CUSTOM" as const, ...(line.customName ? { customName: line.customName } : {}) } : {}), sku: line.sku ?? "", productName: line.productName, variantDescription: line.variantDescription, quantity: line.quantity,
        ...(imageUrl ? { imageUrl } : {}), ...(line.note ? { note: line.note } : {}),
      };
    }),
    totalUnits: sorted.reduce((sum, line) => sum + line.quantity, 0),
    ...(order.notes ? { notes: order.notes } : {}),
    ...(order.giftWrap ? { giftWrap: true } : {}),
    ...(order.giftMessage ? { giftMessage: order.giftMessage } : {}),
    ...(order.fulfilment.deliveryInstructions ? { deliveryInstructions: order.fulfilment.deliveryInstructions } : {}),
  };
}

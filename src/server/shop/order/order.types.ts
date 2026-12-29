import type { LocalizedString, Money } from "@kira-joo/toolkit-common";
import type { OrderSchema } from "../../commerce/order.schema";
import type { OrderStatus, PaymentStatus } from "../../engines/order-state/order-state.types";

/**
 * Response shape for `POST /api/shop/orders` — customer's view of the placed
 * order, per MDS §11.2.
 *
 * Mirrors `PlacedOrderResult` from the engine but adds customer-facing fields
 * like `promisedWindow` from fulfilment resolution.
 */
export interface PlaceOrderView {
  orderId: string;
  orderNumber: string;
  subtotal: Money;
  discount: Money;
  tax: Money;
  total: Money;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  promisedWindow?: { from: Date; to: Date };
  /** Guest orders only — the capability to view, cancel and pay this order (`x-order-access-token`). Never present for a customer order. */
  accessToken?: string;
}

/**
 * Single item in `GET /api/shop/orders` list — minimal fields for order
 * history browsing.
 */
export interface OrderListItemView {
  orderId: string;
  orderNumber: string;
  placedAt: Date;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  total: Money;
  itemCount: number;
}

/**
 * Order line for detail view — includes product/variant snapshot plus pricing.
 */
export interface OrderLineView {
  /** The order line's own id — what `POST /api/shop/returns` names per line. */
  orderLineId: string;
  lineNumber: number;
  /** `"CUSTOM"` for a staff-added item that is not a catalog product; absent for every catalog line. A custom line has an empty `variantId`/`sku`, a null `productId` and an image only when the store gave it one, and is not returnable or reviewable. */
  kind?: "CUSTOM";
  /** A custom item's name per language as staff typed it; `productName` is the one resolved for the order's locale. */
  customName?: { ar?: string; en?: string };
  variantId: string;
  /** The product bought — what `POST /api/shop/reviews` names. */
  productId: string | null;
  sku: string;
  productName: string;
  variantDescription: string;
  quantity: number;
  unitPrice: Money;
  lineTotal: Money;
  /** The note the store attached to this item. Absent when none. */
  note?: string;
  /** The product's image as of placement (the line's own snapshot), else its current catalog image. Absent when neither exists. */
  imageUrl?: string;
}

/**
 * Full order detail for `GET /api/shop/orders/[orderNumber]` — everything the
 * customer needs to track their order.
 */
export interface OrderDetailView {
  orderId: string;
  orderNumber: string;
  placedAt: Date;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  lines: OrderLineView[];
  subtotal: Money;
  discount: Money;
  tax: Money;
  /** Gift box & wrapping, when chosen: its snapshotted fee (already in `total`). */
  giftWrap?: Pick<NonNullable<OrderSchema["giftWrap"]>, "fee" | "quantity" | "unitFee">;
  total: Money;
  /** The message that goes with a gift, when the order has one. */
  giftMessage?: string;
  fulfilment: {
    mode: "DELIVERY" | "PICKUP";
    fee: Money;
    zone?: string;
    /** Delivery instructions the store recorded for the courier. */
    deliveryInstructions?: string;
    dispatchBy?: Date;
    promisedWindow?: { from: Date; to: Date };
    addressSnapshot?: {
      recipientName: string;
      phone: string;
      addressLine1: string;
      addressLine2?: string;
      city: string;
      governorate: string;
      postalCode?: string;
    };
    pickupLocationSnapshot?: {
      name: string;
      address: string;
      phone: string;
    };
  };
  payment: OrderPaymentView;
  /** The customer's own checkout note, echoed back. Absent when none was given. */
  notes?: string;
  /** Carrier and tracking number staff entered. `url` is the link frozen when they did — render it only as a link to an `https` page. Absent until the order ships with tracking. */
  tracking?: { carrierName: string; trackingNumber: string; url: string };
  /** Present when this order has an invoice (`GET .../invoice`); orders placed before invoices existed have none. */
  invoiceNumber?: string;
  /** Customer-safe, chronological: `{ type, at }` only — no actor, reason or internal event. */
  timeline: OrderTimelineView;
  canCancel: boolean;
}

export type OrderTimelineView = Array<{
  type:
    | "ORDER_PLACED"
    | "ORDER_EDITED"
    | "ORDER_CONFIRMED"
    | "ORDER_PROCESSING"
    | "ORDER_READY_FOR_PICKUP"
    | "ORDER_SHIPPED"
    | "ORDER_IN_TRANSIT"
    | "ORDER_DELIVERED"
    | "ORDER_COLLECTED"
    | "ORDER_CANCELLED"
    | "PAYMENT_SUBMITTED"
    | "PAYMENT_VERIFIED"
    | "PAYMENT_REJECTED"
    | "PAYMENT_REFUNDED";
  at: Date;
}>;

export interface OrderPaymentView {
  method: string;
  status: PaymentStatus;
  /** Only while `status` is REJECTED — the staff reason, verbatim. */
  rejectionReason?: string;
  /** Where to pay, as frozen at placement — only while the customer still has something to pay or prove. */
  destination?: { accountName?: string; number?: string; handle?: string };
  /** How to pay, as frozen at placement, in both locales. */
  instructions?: LocalizedString;
  /**
   * Payment-policy fields — present only on an order placed under the policy (`policy === "DEPOSIT_50_V1"`, an
   * identifier for "proof-required InstaPay / Vodafone Cash order"); a legacy order carries none of them, and a
   * client branches on `policy`.
   */
  policy?: "DEPOSIT_50_V1";
  amountReceived?: string;
  remainingBalance?: string;
  overpaid?: string;
  /** Every receipt the customer submitted, oldest first — a payment staff recorded without a receipt is not listed (it counts in `amountReceived`). `amountVerified` is what staff counted; `amountClaimed` is only what the customer said. */
  proofs?: OrderPaymentProofView[];
}

export interface OrderPaymentProofView {
  submittedAt: Date;
  status: "SUBMITTED" | "VERIFIED" | "REJECTED";
  amountClaimed?: string;
  amountVerified?: string;
  reviewedAt?: Date;
  rejectionReason?: string;
}

/**
 * Response shape for `POST /api/shop/orders/[orderNumber]/payment-proof` —
 * confirms the submission and the order's new payment status. The proof
 * asset itself is never echoed back (no URL exists to hand back — see
 * `PaymentProofSchema`'s own doc comment); retrieval is a separate,
 * signed-URL-minting route, out of scope for this batch.
 */
export interface PaymentProofSubmissionView {
  proofId: string;
  submittedAt: Date;
  paymentStatus: PaymentStatus;
}

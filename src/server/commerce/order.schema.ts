import {
  MongoField,
  MongoSchema,
  Relation,
  Unique,
  createMongoModel,
  localizedStringSchema,
} from "@kira-joo/backend-toolkit-mongoose";
import { moneyDoubleField } from "../core/money/money-double-field";
import type { LocalizedString, Money } from "@kira-joo/toolkit-common";
import mongoose from "mongoose";
import type { TrackingProviderId } from "../fulfilment/tracking/tracking-provider-ids";

/**
 * Order timeline event types — the business lifecycle, not a generic audit
 * trail. Distinct from `ActivityLog`: this records what happened to the
 * ORDER (meaningful for a customer or a support agent reading its history);
 * `ActivityLog` records who-did-what across every entity, for compliance.
 * An order's timeline is a strict subset of what could theoretically be
 * logged about it.
 */
export type OrderTimelineEventType =
  | "ORDER_PLACED"
  | "ORDER_EDITED"
  | "ORDER_CONFIRMED"
  | "ORDER_PROCESSING"
  | "ORDER_READY_FOR_PICKUP"
  | "ORDER_SHIPPED"
  /** Optional step after SHIPPED ("dispatched"): the courier has the parcel and it is moving. */
  | "ORDER_IN_TRANSIT"
  | "ORDER_DELIVERED"
  /** The terminal event for a PICKUP order — the customer collected it. */
  | "ORDER_COLLECTED"
  | "ORDER_CANCELLED"
  /** Staff added or corrected the carrier / tracking number after the order shipped. Staff-only: the customer sees the tracking itself. */
  | "ORDER_TRACKING_UPDATED"
  | "PAYMENT_SUBMITTED"
  | "PAYMENT_VERIFIED"
  | "PAYMENT_REJECTED"
  | "PAYMENT_REFUNDED"
  | "RETURN_REQUESTED"
  | "RETURN_APPROVED"
  | "RETURN_REJECTED"
  | "RETURN_RECEIVED"
  | "REFUND_ISSUED";

const orderTimelineEntrySchema = new mongoose.Schema(
  {
    type: { type: String, required: true },
    at: { type: Date, required: true },
    actorId: { type: mongoose.Schema.Types.ObjectId, required: false },
    actorType: { type: String, enum: ["STAFF", "CUSTOMER", "SYSTEM"], required: true },
    reason: { type: String, required: false },
    metadata: { type: mongoose.Schema.Types.Mixed, required: false },
  },
  { _id: false }
);

export interface OrderTimelineEntry {
  type: OrderTimelineEventType;
  at: Date;
  actorId?: mongoose.Types.ObjectId;
  actorType: "STAFF" | "CUSTOMER" | "SYSTEM";
  reason?: string;
  metadata?: Record<string, unknown>;
}

/**
 * Order.
 *
 * Idempotency key is scoped by route and actor before uniqueness (not raw globally-unique).
 * Order lines snapshot everything — including SKU, payment destination, shipping, promotion.
 *
 * **Order status and payment status are separate axes** (corrective fix — the
 * original v1 of this schema collapsed both into one `status` enum, including
 * `PENDING_PAYMENT` and `REFUNDED` alongside fulfilment states. A COD order must
 * progress through fulfilment while unpaid, and a transfer order must be
 * payable before it is confirmed; one enum cannot represent both without an
 * invalid combination becoming representable. See this repo's own CLAUDE.md
 * non-negotiable #6.
 *
 * **Phase 4A.5 — two changes, both found by the pre-implementation
 * architecture review:**
 *
 * 1. `paymentMethod`/`paymentStatus`/`paymentDestination` (three flat top-level
 *    fields) are replaced by structured `payment{}` — see that field's own
 *    doc comment for the full design. The prior `paymentMethod` enum
 *    (`"COD"|"WALLET"|"CARD"`) is gone: `"CARD"` never matched what the
 *    storefront's own documented payment methods actually are (COD / wallet
 *    transfer / InstaPay transfer, no card in v1), and a fixed union has to
 *    be edited in code for every new configured method — `payment.method`
 *    is now a plain string validated against `PaymentSettings.methods[]` at
 *    the route layer (no route exists yet in this phase).
 * 2. `timeline[]` is added. It did not exist at all — confirmed absent by
 *    direct reading, and independently confirmed missing by
 *    `engines/returns/return-eligibility.ts`'s own doc comment, which named
 *    the gap it was working around. This repo's own `CLAUDE.md`
 *    non-negotiable #7 already requires it ("every state transition...
 *    appends to the order timeline with actor, timestamp and reason") — this
 *    was a real gap against an existing rule, not a new requirement.
 *    Appends go through the typed `appendOrderTimelineEntry()` helper
 *    (`order-timeline.ts`), never a raw `$push` literal — `restaurant-platform-staff`'s
 *    own `transitionOrder()` has a live field-shape mismatch in its `$push`
 *    (writes `actor`, the schema declares `actorId`; omits the
 *    schema's required `actorType` entirely) that a typed append cannot
 *    reproduce, because the compiler checks the literal against
 *    `OrderTimelineEntry` before it is ever sent to Mongo.
 */
@MongoSchema({ timestamps: true })
export class OrderSchema {
  _id!: mongoose.Types.ObjectId;

  /**
   * Sequential order number for invoices.
   * Must start correct — retrofitting a sequence is painful.
   */
  @Unique()
  @MongoField({ type: String, required: true })
  orderNumber!: string;

  /**
   * Indexed: a signed-in customer's orders are always read by it — "my
   * orders" (then sorted by `placedAt` within that customer's own small set),
   * the promotion-eligibility order count, and every order lookup scoped to
   * its owner.
   */
  @Relation(() => CustomerSchema)
  @MongoField({ type: mongoose.Schema.Types.ObjectId, required: false, ref: "Customer", index: true })
  customerId?: mongoose.Types.ObjectId;

  /**
   * Guest orders have no customerId.
   */
  @MongoField({ type: String, required: false })
  guestPhone?: string;

  @MongoField({ type: String, required: false })
  guestEmail?: string;

  @MongoField({ type: String, required: false })
  guestName?: string;

  @MongoField({ type: String, enum: ["ar", "en"], required: false })
  checkoutLocale?: "ar" | "en";

  /**
   * Idempotency key — scoped by route and actor before uniqueness.
   */
  @MongoField({ type: String, required: true })
  idempotencyKey!: string;

  /**
   * Fulfilment snapshot — never a reference. What the customer was shown and
   * agreed to must not change retroactively.
   *
   * `mode` selects which of `addressSnapshot` / `pickupLocationSnapshot` is
   * populated. Both are snapshots, never `@Relation`s — a pickup location's
   * live address may change after the order that referenced it was placed.
   */
  @MongoField({
    type: new mongoose.Schema(
      {
        mode: { type: String, enum: ["DELIVERY", "PICKUP"], required: true },
        addressSnapshot: {
          type: new mongoose.Schema(
            {
              recipientName: { type: String, required: true },
              phone: { type: String, required: true },
              addressLine1: { type: String, required: true },
              addressLine2: { type: String },
              city: { type: String, required: true },
              governorate: { type: String, required: true },
              postalCode: { type: String },
            },
            { _id: false }
          ),
          required: false,
        },
        pickupLocationSnapshot: {
          type: new mongoose.Schema(
            {
              name: { type: String, required: true },
              address: { type: String, required: true },
              phone: { type: String, required: true },
            },
            { _id: false }
          ),
          required: false,
        },
        zone: { type: String, required: false },
        /**
         * `zone` is a name staff typed for this order alone (a governorate with no `DeliveryZone`, or a method such as
         * "Uber"), and `fee` is the price they set with it. There is no `zoneId`, and the name is never matched back to a
         * saved zone, even one spelled the same. Set only by the Admin Order Editor.
         */
        zoneCustom: { type: Boolean, required: false },
        /** Staff-written delivery instructions ("call before arriving", "leave with the neighbour"); customer-visible. Set only by the Admin Order Editor. */
        deliveryInstructions: { type: String, required: false },
        /** Informational reference to the `DeliveryZone` the snapshot above was resolved from at placement time — never re-read; a zone changing or being soft-deleted later must not alter this order. */
        zoneId: { type: mongoose.Schema.Types.ObjectId, required: false },
        fee: moneyDoubleField({ required: true }),
        dispatchBy: { type: Date, required: false },
        /**
         * Set on delivery orders placed under the "estimate counts from confirmation" rule: confirming the order
         * re-dates `dispatchBy`/`promisedWindow` from the confirmation instant (admin/orders/confirmation-promise.ts).
         * Absent on orders placed before the rule — their saved promise is never recalculated.
         */
        promiseFromConfirmation: { type: Boolean, required: false },
        promisedWindow: {
          type: new mongoose.Schema(
            {
              from: { type: Date, required: true },
              to: { type: Date, required: true },
            },
            { _id: false }
          ),
          required: false,
        },
      },
      { _id: false }
    ),
    required: true,
  })
  fulfilment!: {
    mode: "DELIVERY" | "PICKUP";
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
    zone?: string;
    zoneCustom?: boolean;
    deliveryInstructions?: string;
    zoneId?: mongoose.Types.ObjectId;
    fee: Money;
    dispatchBy?: Date;
    promiseFromConfirmation?: boolean;
    promisedWindow?: { from: Date; to: Date };
  };

  @MongoField(moneyDoubleField({ required: true }))
  subtotal!: Money;

  @MongoField(moneyDoubleField({ defaultZero: true }))
  discount!: Money;

  @MongoField(moneyDoubleField({ defaultZero: true }))
  tax!: Money;

  /**
   * Gift box & wrapping, when the customer chose it: the fee as charged, SNAPSHOTTED (a later price change in
   * Settings never alters this order). Absent when not chosen. Already included in `total`; staff see it on the order
   * and the packing slip, the customer on their order and invoice.
   */
  @MongoField({
    type: new mongoose.Schema({
      fee: moneyDoubleField({ required: true }),
      quantity: { type: Number, min: 1, validate: Number.isSafeInteger, required: false },
      unitFee: moneyDoubleField(),
    }, { _id: false }),
    required: false,
  })
  giftWrap?: { fee: Money; quantity?: number; unitFee?: Money };

  @MongoField(moneyDoubleField({ required: true }))
  total!: Money;

  /**
   * Running total of every refund recorded against this order — the payment
   * refund (`payment.refund.amount`) plus each refunded return
   * (`Return.refundAmount`). Only `reserveOrderRefund()` moves it, in the same
   * transaction as the refund record, and only while it stays within `total`:
   * the one place the "cumulative refunds never exceed what was paid"
   * invariant is enforced, and the document two concurrent refunds conflict on.
   */
  @MongoField(moneyDoubleField({ defaultZero: true }))
  refundedTotal!: Money;

  /**
   * Fulfilment axis. Never carries a payment concept — see `payment.status`.
   * `READY_FOR_PICKUP` and `COLLECTED` only apply to `fulfilment.mode === "PICKUP"`;
   * `SHIPPED`, `IN_TRANSIT` and `DELIVERED` only to `"DELIVERY"`. Enforced by
   * the order-state-machine engine, not by the schema.
   *
   * `SHIPPED` is the plan's "dispatched". `IN_TRANSIT` is an optional step after
   * it. `COLLECTED` is a pickup order's terminal state; a pickup order that was
   * completed as `DELIVERED` before `COLLECTED` existed stays valid — there is
   * no migration, and every "completed" rule treats the two alike
   * (`isCompletedStatus`).
   */
  @MongoField({
    type: String,
    enum: ["PLACED", "CONFIRMED", "PROCESSING", "READY_FOR_PICKUP", "SHIPPED", "IN_TRANSIT", "DELIVERED", "COLLECTED", "CANCELLED"],
    default: "PLACED",
  })
  status!: "PLACED" | "CONFIRMED" | "PROCESSING" | "READY_FOR_PICKUP" | "SHIPPED" | "IN_TRANSIT" | "DELIVERED" | "COLLECTED" | "CANCELLED";

  /**
   * Structured payment domain, replacing the prior flat
   * `paymentMethod`/`paymentStatus`/`paymentDestination` fields (Phase
   * 4A.5 — see class doc comment for the full rationale).
   *
   * - `method` — a plain string, not a fixed union. Validated against
   *   `PaymentSettings.methods[].method` at the route layer (no route yet).
   * - `status` — method-agnostic, not proof-specific: `AWAITING_PAYMENT` and
   *   `SUBMITTED` (renamed from `AWAITING_PROOF`/`PROOF_SUBMITTED`) cover
   *   "waiting for either a manual proof or a provider callback" and "proof
   *   uploaded OR provider webhook received, pending reconciliation" — so a
   *   future online-payment method reuses this exact lifecycle with no new
   *   states. `NOT_REQUIRED` remains COD's resting state.
   * - `destinationSnapshot` — what was configured at placement (replaces the
   *   prior free-text `paymentDestination`).
   * - `verification` — set once staff (or, later, a provider) confirms or
   *   rejects. Declared here as real schema fields, not written via an
   *   untyped `$set` onto undeclared paths — `restaurant-platform-staff`'s
   *   own refund `$set` targets `payment.refundReason`/`refundedBy`/
   *   `refundedAt`, none of which its `paymentSchema` actually declares, an
   *   unverified strict-mode risk this schema avoids by declaring `refund{}`
   *   up front.
   * - `provider` — absent for every method today (COD needs neither proof
   *   nor provider; transfer methods need a proof, not a provider). The
   *   extension point: enabling a real online-payment method later means a
   *   `PaymentSettings` row with `requiresProviderIntegration: true` plus a
   *   webhook route that populates this and calls the same
   *   `assertPaymentTransition`/`appendOrderTimelineEntry` machinery — not a
   *   redesign of `Order`, the state machine, or any route already built.
   */
  @MongoField({
    type: new mongoose.Schema(
      {
        method: { type: String, required: true },
        status: {
          type: String,
          enum: ["NOT_REQUIRED", "AWAITING_PAYMENT", "SUBMITTED", "PARTIALLY_PAID", "VERIFIED", "REJECTED", "REFUNDED"],
          default: "NOT_REQUIRED",
        },
        /*
         * The payment policy (`engines/payment-policy`). `policy` and `amountReceived` are optional and written ONLY by
         * placement, never defaulted: an order without `policy` is a legacy order and is judged by the old rules alone.
         * `depositRequired` is LEGACY: orders placed under the first (50% deposit) version carry it; it is no longer
         * written or read for any logic, and no migration removes it.
         * `amountReceived` is always the Decimal sum of this order's VERIFIED proofs' `amountVerified`, rewritten in
         * the transaction that changes a proof — never `$inc` on a double. A payment staff recorded without a receipt is
         * a VERIFIED row there too (`source: "STAFF"`), so it is part of the same sum.
         */
        policy: { type: String, required: false },
        depositRequired: moneyDoubleField(),
        amountReceived: moneyDoubleField(),
        destinationSnapshot: {
          type: new mongoose.Schema(
            { accountName: { type: String, required: false }, number: { type: String, required: false }, handle: { type: String, required: false } },
            { _id: false }
          ),
          required: false,
        },
        instructionsSnapshot: { type: localizedStringSchema(), required: false },
        verification: {
          type: new mongoose.Schema(
            {
              verifiedBy: { type: mongoose.Schema.Types.ObjectId, required: false },
              verifiedAt: { type: Date, required: false },
              rejectionReason: { type: String, required: false },
            },
            { _id: false }
          ),
          required: false,
        },
        refund: {
          type: new mongoose.Schema(
            {
              reason: { type: String, required: false },
              by: { type: mongoose.Schema.Types.ObjectId, required: false },
              at: { type: Date, required: false },
              reference: { type: String, required: false },
              amount: moneyDoubleField(),
            },
            { _id: false }
          ),
          required: false,
        },
        provider: {
          type: new mongoose.Schema({ name: { type: String, required: false }, externalReference: { type: String, required: false } }, { _id: false }),
          required: false,
        },
      },
      { _id: false }
    ),
    required: true,
  })
  payment!: {
    method: string;
    status: "NOT_REQUIRED" | "AWAITING_PAYMENT" | "SUBMITTED" | "PARTIALLY_PAID" | "VERIFIED" | "REJECTED" | "REFUNDED";
    /** `DEPOSIT_50_V1` (an identifier, not a rule) on a proof-required InstaPay / Vodafone Cash order; absent on a legacy order. */
    policy?: string;
    /** LEGACY: the 50% deposit snapshot of the first policy version. No longer written or read for logic; kept so old documents stay valid. */
    depositRequired?: Money;
    /** The sum of this order's staff-VERIFIED proofs. Stamped orders only; starts at 0. */
    amountReceived?: Money;
    destinationSnapshot?: { accountName?: string; number?: string; handle?: string };
    /** The payment instructions as shown at placement ("transfer to X, then upload the receipt"), frozen like the destination. */
    instructionsSnapshot?: LocalizedString;
    verification?: { verifiedBy?: mongoose.Types.ObjectId; verifiedAt?: Date; rejectionReason?: string };
    refund?: { reason?: string; by?: mongoose.Types.ObjectId; at?: Date; reference?: string; amount?: Money };
    provider?: { name?: string; externalReference?: string };
  };

  /**
   * Business timeline — see the module-level `OrderTimelineEventType` doc
   * comment. Append only via `appendOrderTimelineEntry()`
   * (`order-timeline.ts`); never push a raw literal here.
   */
  @MongoField({ type: [orderTimelineEntrySchema], default: () => [] })
  timeline!: OrderTimelineEntry[];

  @MongoField({ type: Date, required: false })
  customerCancelUntil?: Date;

  /**
   * Indexed: every report and list reads orders by when they were placed —
   * the sales summary's range scan, the admin order list's default sort
   * (newest first), and the payment queue's oldest-first sort. One ascending
   * index serves both directions.
   */
  @MongoField({ type: Date, required: true, index: true })
  placedAt!: Date;

  /** The customer's note from checkout (trimmed, at most 500 characters). Absent when none was given. Never staff-written: staff reasons live on the timeline. */
  @MongoField({ type: String, required: false })
  notes?: string;

  /**
   * Carrier and tracking number, entered by staff when the order ships (or later). A SNAPSHOT: `carrierName` and
   * `url` are frozen at the moment of entry, so renaming a carrier or editing its URL template in settings never
   * changes a link a customer was already given. Absent until staff enter one. Every change after the first is
   * recorded on the timeline (`ORDER_TRACKING_UPDATED`) with who made it.
   */
  @MongoField({
    type: new mongoose.Schema(
      {
        carrierKey: { type: String, required: true },
        carrierName: { type: String, required: true },
        trackingNumber: { type: String, required: true },
        url: { type: String, required: true },
        integration: { type: String, enum: ["link", "api"], required: true },
        provider: { type: String, required: false },
        logoUrl: { type: String, required: false },
        updatedAt: { type: Date, required: true },
        updatedBy: { type: mongoose.Schema.Types.ObjectId, required: false },
      },
      { _id: false }
    ),
    required: false,
  })
  tracking?: {
    carrierKey: string;
    carrierName: string;
    trackingNumber: string;
    url: string;
    /** Frozen with the rest: "api" orders are polled through `provider`; "link" orders only carry the link. */
    integration: "link" | "api";
    provider?: TrackingProviderId;
    logoUrl?: string;
    updatedAt: Date;
    updatedBy?: mongoose.Types.ObjectId;
  };

  /**
   * Sequential invoice number (`INV-000001`), allocated INSIDE the placement transaction from its own counter
   * (`invoices/allocate-invoice-number.ts`) — a rolled-back placement returns its number, so there are no gaps from
   * failures. A cancelled order KEEPS its number (the invoice is shown as void, never renumbered or reused).
   * Absent on orders placed before invoices existed; those have no invoice and are not backfilled.
   */
  @Unique({ sparse: true })
  @MongoField({ type: String, required: false })
  invoiceNumber?: string;

  /**
   * What the invoice needs that the order did not otherwise freeze: who sold it (the store profile as it was at
   * placement) and how tax was applied (the store's tax mode is configuration and may change later). The invoice
   * is built entirely from the order, its lines and this — never from today's store profile.
   */
  @MongoField({
    type: new mongoose.Schema(
      {
        issuedAt: { type: Date, required: true },
        seller: {
          type: new mongoose.Schema(
            {
              name: { type: localizedStringSchema(), required: true },
              phone: { type: String, required: false },
              email: { type: String, required: false },
            },
            { _id: false }
          ),
          required: false,
        },
        tax: {
          type: new mongoose.Schema({ mode: { type: String, enum: ["INCLUDED", "ADDED"], required: true }, rate: { type: Number, required: true } }, { _id: false }),
          required: true,
        },
      },
      { _id: false }
    ),
    required: false,
  })
  invoiceSnapshot?: {
    issuedAt: Date;
    seller?: { name: LocalizedString; phone?: string; email?: string };
    tax: { mode: "INCLUDED" | "ADDED"; rate: number };
  };

  /**
   * D-13: the version of the `terms` page the customer accepted at checkout,
   * and when. The version's text is kept in `PageRevision`, so this number
   * stays readable after the terms are edited. Optional only because orders
   * placed before D-13 carry neither; placement now always sets both.
   */
  @MongoField({ type: Number, required: false })
  termsVersionAccepted?: number;

  @MongoField({ type: Date, required: false })
  acceptedAt?: Date;

  /**
   * The promotion this order was given, frozen at placement (approved 2026-10-22,
   * docs/store/phases/07-promotion-identity-proposal.md). `promotionId` is the
   * stable identity per-customer usage is counted by, so renaming or removing a
   * code cannot reset anyone's limit, and automatic promotions (no code) can be
   * counted at all. The rest is what the customer was shown, so editing the
   * promotion later never changes this order.
   *
   * Optional, additive, and never backfilled: orders placed before it carry no
   * snapshot and are still counted by the code on their lines
   * (`OrderLineSchema.promotionCode`, see derive-promotion-context.ts). No new
   * index — the count reads one customer's orders through the `customerId` index.
   */
  @MongoField({
    type: new mongoose.Schema(
      {
        promotionId: { type: mongoose.Schema.Types.ObjectId, required: true, ref: "Promotion" },
        code: { type: String, required: false },
        automatic: { type: Boolean, required: true },
        name: { type: localizedStringSchema(), required: true },
        type: { type: String, enum: ["PERCENT", "FIXED", "FREE_SHIPPING"], required: true },
        value: moneyDoubleField({ required: false }),
      },
      { _id: false }
    ),
    required: false,
  })
  appliedPromotion?: {
    promotionId: mongoose.Types.ObjectId;
    code?: string;
    automatic: boolean;
    name: LocalizedString;
    type: "PERCENT" | "FIXED" | "FREE_SHIPPING";
    value?: Money;
  };

  /**
   * The message that goes with a gift (customer-visible; on the packing slip and both order pages, not on the invoice).
   * Written only by the Admin Order Editor; absent when none was given. At most 1000 characters.
   */
  @MongoField({ type: String, required: false, maxlength: 1000 })
  giftMessage?: string;

  /**
   * A staff-granted discount of a fixed amount, present INSTEAD of `appliedPromotion` (the two are mutually
   * exclusive): the amount actually taken off the subtotal (never more than the subtotal), why, who and when. Written
   * only by the Admin Order Editor. `discount` carries the same amount; this records that it was a staff decision.
   */
  @MongoField({
    type: new mongoose.Schema(
      {
        amount: moneyDoubleField({ required: true }),
        reason: { type: String, required: false },
        by: { type: mongoose.Schema.Types.ObjectId, required: true },
        at: { type: Date, required: true },
      },
      { _id: false }
    ),
    required: false,
  })
  manualDiscount?: { amount: Money; reason?: string; by: mongoose.Types.ObjectId; at: Date };
}

// Forward declaration
class CustomerSchema {
  _id!: mongoose.Types.ObjectId;
}

export const OrderModel = createMongoModel("Order", OrderSchema);

/**
 * Order line — snapshots everything, including SKU.
 *
 * Per Phase 2 invariant: a receipt and every return flow need to know exactly
 * which variant was bought. Renaming a product or changing a price must never
 * alter a historical order.
 */
@MongoSchema({ timestamps: true })
export class OrderLineSchema {
  _id!: mongoose.Types.ObjectId;

  @Relation(() => OrderSchema)
  @MongoField({ type: mongoose.Schema.Types.ObjectId, required: true, ref: "Order" })
  orderId!: mongoose.Types.ObjectId;

  @MongoField({ type: Number, required: true })
  lineNumber!: number;

  /**
   * Variant reference for current data (stock returns, re-order).
   */
  @Relation(() => VariantSchema)
  @MongoField({ type: mongoose.Schema.Types.ObjectId, required: false, ref: "Variant" })
  variantId?: mongoose.Types.ObjectId;

  /**
   * `"CUSTOM"` marks a staff-added item that is not a catalog product (Admin Order Editor only): no variantId, productId,
   * SKU or cost, and it never moves stock. Absent on every catalog line. Read it through `isCustomLine`.
   */
  @MongoField({ type: String, enum: ["CUSTOM"], required: false })
  kind?: "CUSTOM";

  /** A custom line's name as staff typed it, per language (at least one is set). `productName` carries the resolved one. */
  @MongoField({ type: new mongoose.Schema({ ar: { type: String, required: false, maxlength: 200 }, en: { type: String, required: false, maxlength: 200 } }, { _id: false }), required: false })
  customName?: { ar?: string; en?: string };

  /**
   * The product this line was bought from — snapshotted at placement, as
   * 04-cross-repo-architecture §6 requires ("product and variant ids"). A
   * review and a "buy again" name the product, not the variant. Optional only
   * because lines placed before 2026-10-20 lack it; readers fall back to the
   * variant's product for those.
   */
  @MongoField({ type: mongoose.Schema.Types.ObjectId, required: false, ref: "Product" })
  productId?: mongoose.Types.ObjectId;

  /**
   * SKU snapshot — the restaurant's order line has no SKU field anywhere.
   * For a store that is a defect.
   */
  @MongoField({ type: String, required: false })
  sku?: string;

  @MongoField({ type: String, required: true })
  productName!: string;

  /** A catalog line's variant label; a custom line's description. Always written (possibly ""), never required at the schema level so "" is storable. */
  @MongoField({ type: String, required: false, default: "" })
  variantDescription!: string;

  @MongoField({ type: Number, required: true, min: 1 })
  quantity!: number;

  @MongoField(moneyDoubleField({ required: true }))
  unitPrice!: Money;

  @MongoField(moneyDoubleField({ required: true }))
  lineTotal!: Money;

  /**
   * The variant's cost price at the moment of sale — absent when none was set. Margin reporting (v2) reads
   * this, never the variant's current cost: a cost changed later must not rewrite the margin of a past sale,
   * and a sale placed without the snapshot can never recover it.
   */
  @MongoField(moneyDoubleField())
  unitCost?: Money;

  /**
   * Applied promotion snapshot.
   */
  @MongoField({ type: String, required: false })
  promotionCode?: string;

  /**
   * The product's primary image URL as it was at placement (`images[0] ?? listing.primaryImage`, `secureUrl`) —
   * snapshotted so a historical order still shows what was bought after the product is edited or deleted.
   * Optional: orders placed before the snapshot carry none and fall back to the live product.
   * On a custom line it is the picture staff gave it: a link of their own, or an upload (then `imagePublicId` is set too).
   */
  @MongoField({ type: String, required: false })
  imageUrl?: string;

  /**
   * A custom line's UPLOADED picture, by its storage id — what keeps the image cleanup from treating it as unused, and
   * what is destroyed once the line drops it. Absent for a picture given as a link (never ours to delete) and on every catalog line.
   */
  @MongoField({ type: String, required: false })
  imagePublicId?: string;

  @MongoField(moneyDoubleField({ defaultZero: true }))
  lineDiscount!: Money;

  /** A note staff attached to this item ("engrave: Sara"); customer-visible, printed on the packing slip and invoice. At most 500 characters. */
  @MongoField({ type: String, required: false, maxlength: 500 })
  note?: string;

  /** True when staff set this line's unit price by hand instead of taking the catalog price (Admin Order Editor). */
  @MongoField({ type: Boolean, required: false })
  priceOverridden?: boolean;
}

// Forward declaration
class VariantSchema {
  _id!: mongoose.Types.ObjectId;
}

export const OrderLineModel = createMongoModel("OrderLine", OrderLineSchema);

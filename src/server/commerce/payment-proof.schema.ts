import { MongoField, MongoSchema, Relation, createMongoModel } from "@kira-joo/backend-toolkit-mongoose";
import type { Money } from "@kira-joo/toolkit-common";
import mongoose from "mongoose";
import { moneyDoubleField } from "../core/money/money-double-field";

/**
 * PaymentProof — submission HISTORY, new in Phase 4A.5.
 *
 * `Order.payment` holds CURRENT payment state; this collection holds every
 * submission attempt as its own row. Justified by MDS's own requirement
 * that "a rejected proof reopens submission with the staff reason shown" —
 * a single overwritable field (the shape `restaurant-platform-staff` uses,
 * `payment.proofAsset` as one `Mixed` field) loses the rejected image and
 * the rejection reason the moment a customer resubmits, which is exactly
 * the evidence a manual-verification business needs to keep for a dispute.
 *
 * `asset` intentionally does **not** use `imageAssetField()` /
 * `ImageAsset` — that type carries a `secureUrl`, a permanent public CDN
 * URL, which is exactly wrong for a bank receipt. Storing only
 * `{publicId, format, bytes, mimeType, filename}` (Cloudinary's `private`
 * delivery type via `createCloudinaryPrivateAssets`) means there is no URL
 * to leak through history, referrers, or a forwarded screenshot — retrieval
 * mints a short-lived signed URL per request, behind the same permission
 * check that guards the order (route layer, Phase 4B; this schema only
 * fixes the storage shape).
 *
 * **A row can also be a payment staff recorded without a receipt** (`source: "STAFF"`): cash in hand, or a transfer they
 * saw arrive. It is written already VERIFIED, with `amountVerified`, the `method` staff said it was paid with and no
 * `asset`. It lives here — not in a list of its own — because `Order.payment.amountReceived` is always REWRITTEN as the
 * sum of this collection's VERIFIED rows: money kept anywhere else would be wiped by the next receipt verification.
 */
@MongoSchema({ timestamps: true })
export class PaymentProofSchema {
  _id!: mongoose.Types.ObjectId;

  @Relation(() => OrderSchema)
  @MongoField({ type: mongoose.Schema.Types.ObjectId, required: true, ref: "Order" })
  orderId!: mongoose.Types.ObjectId;

  @MongoField({ type: Date, required: true })
  submittedAt!: Date;

  @MongoField({
    type: new mongoose.Schema(
      {
        publicId: { type: String, required: true },
        format: { type: String, required: true },
        bytes: { type: Number, required: true },
        mimeType: { type: String, required: true },
        filename: { type: String, required: true },
      },
      { _id: false }
    ),
    // Every receipt has its file; only a payment staff recorded themselves has none. Mongoose takes a function here and the
    // toolkit passes it through, but `MongoFieldOptions.required` is typed as a plain boolean — hence the cast.
    required: function (this: { source?: string }) {
      return this.source !== "STAFF";
    } as unknown as boolean,
  })
  asset?: { publicId: string; format: string; bytes: number; mimeType: string; filename: string };

  /** Absent on a customer's receipt; `STAFF` on a payment staff recorded without one. */
  @MongoField({ type: String, enum: ["STAFF"], required: false })
  source?: "STAFF";

  /** `STAFF` rows only: how the money was paid (`engines/payment-policy/manual-payment.ts`). May differ from the method the customer chose at checkout. */
  @MongoField({ type: String, required: false })
  method?: string;

  /** `STAFF` rows only: the staff member's own note (a transfer number, who took the cash). Never shown to the customer. */
  @MongoField({ type: String, required: false })
  note?: string;

  @MongoField({ type: String, enum: ["SUBMITTED", "VERIFIED", "REJECTED"], default: "SUBMITTED" })
  status!: "SUBMITTED" | "VERIFIED" | "REJECTED";

  /** What the customer said they transferred. Required for an order placed under the payment policy; absent on legacy proofs. A claim only — never counts as money. */
  @MongoField(moneyDoubleField())
  amountClaimed?: Money;

  /** What staff verified against the receipt — the only figure that counts toward `Order.payment.amountReceived`. Set when the proof is verified. */
  @MongoField(moneyDoubleField())
  amountVerified?: Money;

  @MongoField({ type: mongoose.Schema.Types.ObjectId, required: false })
  reviewedBy?: mongoose.Types.ObjectId;

  @MongoField({ type: Date, required: false })
  reviewedAt?: Date;

  @MongoField({ type: String, required: false })
  rejectionReason?: string;
}

// Forward declaration
class OrderSchema {
  _id!: mongoose.Types.ObjectId;
}

export const PaymentProofModel = createMongoModel("PaymentProof", PaymentProofSchema);

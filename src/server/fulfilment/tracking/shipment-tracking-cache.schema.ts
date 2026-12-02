import { MongoField, MongoSchema, Unique, createMongoModel } from "@kira-joo/backend-toolkit-mongoose";
import mongoose from "mongoose";
import type { NormalizedTracking, UnavailableReason } from "./tracking.types";

/**
 * Last known state of one provider + tracking number — a cache, shared by every order that carries the number and by
 * every reader (staff and customer). Only the NORMALIZED result is stored: the provider's raw body never is.
 *
 * `fetchedAt` is the last ATTEMPT (it drives freshness, so a failing provider is not hammered); `lastGood` is the last
 * successful result, kept so a later failure can still be served, marked stale. `expiresAt` is a TTL anchor ~30 days
 * after last use, so numbers nobody looks at any more disappear.
 */
@MongoSchema({ timestamps: false })
export class ShipmentTrackingCacheSchema {
  _id!: mongoose.Types.ObjectId;

  /** `${provider}:${trackingNumber}` — one document per shipment. */
  @Unique()
  @MongoField({ type: String, required: true })
  key!: string;

  @MongoField({ type: String, required: true })
  provider!: string;

  @MongoField({ type: String, required: true })
  trackingNumber!: string;

  @MongoField({ type: String, enum: ["found", "not_found", "unavailable"], required: false })
  lastOutcome?: "found" | "not_found" | "unavailable";

  @MongoField({ type: String, required: false })
  unavailableReason?: UnavailableReason;

  @MongoField({ type: Date, required: false })
  fetchedAt?: Date;

  @MongoField({ type: mongoose.Schema.Types.Mixed, required: false })
  lastGood?: { tracking: NormalizedTracking; fetchedAt: Date };

  /** The last staff-initiated refresh, claimed atomically to throttle the manual button. */
  @MongoField({ type: Date, required: false })
  lastManualRefreshAt?: Date;

  @MongoField({ type: Date, required: true, expires: 0 })
  expiresAt!: Date;
}

export const ShipmentTrackingCacheModel = createMongoModel("ShipmentTrackingCache", ShipmentTrackingCacheSchema);

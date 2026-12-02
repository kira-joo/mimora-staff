import { shipmentTrackingCacheRepository } from "../../core/repositories";
import type { TrackingCacheStore } from "./shipment-tracking-service";

const isDuplicateKey = (error: unknown) => Boolean(error && typeof error === "object" && ((error as { code?: unknown }).code === 11000 || (error as { name?: unknown }).name === "DuplicateKeyError" || (error as { statusCode?: unknown }).statusCode === 409));

/** Database-only: the cache rows. Every external call stays in the service. */
export function createRepositoryCacheStore(): TrackingCacheStore {
  return {
    async read(key) {
      const doc = await shipmentTrackingCacheRepository.findOne({ where: { key }, skipThrowError: true, lean: true });
      if (!doc || !doc.lastOutcome || !doc.fetchedAt) return null;
      return {
        lastOutcome: doc.lastOutcome,
        unavailableReason: doc.unavailableReason,
        fetchedAt: doc.fetchedAt,
        lastGood: doc.lastGood ? { tracking: doc.lastGood.tracking, fetchedAt: new Date(doc.lastGood.fetchedAt) } : undefined,
      };
    },

    async save(subject, record, expiresAt) {
      const $set = { provider: subject.provider, trackingNumber: subject.trackingNumber, lastOutcome: record.lastOutcome, fetchedAt: record.fetchedAt, expiresAt, ...(record.lastGood ? { lastGood: record.lastGood } : {}), ...(record.unavailableReason ? { unavailableReason: record.unavailableReason } : {}) };
      const $unset = { ...(record.lastGood ? {} : { lastGood: "" }), ...(record.unavailableReason ? {} : { unavailableReason: "" }) };
      try {
        await shipmentTrackingCacheRepository.updateAtomic({ key: `${subject.provider}:${subject.trackingNumber}` }, { $set, ...(Object.keys($unset).length > 0 ? { $unset } : {}) }, { upsert: true, skipThrowError: true });
      } catch (error) {
        if (!isDuplicateKey(error)) throw error; // a concurrent first insert from another instance: its row is as good as ours
      }
    },

    async claimManualRefresh(subject, now, windowMs) {
      const key = `${subject.provider}:${subject.trackingNumber}`;
      try {
        /*
         * One atomic upsert. When the row exists and was refreshed inside the window the filter does not match, the
         * upsert tries to insert the same `key`, and the unique index refuses it: that duplicate IS the throttle.
         */
        const claimed = await shipmentTrackingCacheRepository.updateAtomic(
          { key, $or: [{ lastManualRefreshAt: { $exists: false } }, { lastManualRefreshAt: { $lte: new Date(now.getTime() - windowMs) } }] },
          { $set: { lastManualRefreshAt: now }, $setOnInsert: { provider: subject.provider, trackingNumber: subject.trackingNumber, expiresAt: new Date(now.getTime() + 30 * 24 * 60 * 60_000) } },
          { upsert: true, skipThrowError: true }
        );
        return claimed !== null;
      } catch (error) {
        if (isDuplicateKey(error)) return false;
        throw error;
      }
    },
  };
}

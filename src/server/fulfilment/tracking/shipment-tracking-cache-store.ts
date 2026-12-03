import { isDeepStrictEqual } from "node:util";
import { shipmentTrackingCacheRepository } from "../../core/repositories";
import { CACHE_RETENTION_MS, cacheKey, type TrackingCacheStore } from "./shipment-tracking-service";

const isDuplicateKey = (error: unknown) => Boolean(error && typeof error === "object" && ((error as { code?: unknown }).code === 11000 || (error as { name?: unknown }).name === "DuplicateKeyError" || (error as { statusCode?: unknown }).statusCode === 409));

export function createRepositoryCacheStore(): TrackingCacheStore {
  return {
    async read(key) {
      const doc = await shipmentTrackingCacheRepository.findOne({ where: { key }, skipThrowError: true, lean: true });
      if (!doc || !doc.lastOutcome || !doc.fetchedAt) return null;
      return {
        lastOutcome: doc.lastOutcome,
        unavailableReason: doc.unavailableReason,
        fetchedAt: doc.fetchedAt,
        deliveredAt: doc.deliveredAt,
        lastGood: doc.lastGood ? { tracking: doc.lastGood.tracking, fetchedAt: new Date(doc.lastGood.fetchedAt) } : undefined,
      };
    },

    async claimRefresh(subject, previous, lease, now) {
      try {
        // The freshness snapshot prevents a second fetch if another worker finished between our read and claim.
        // A nonmatching existing row causes the upsert to collide with the unique key.
        const claimed = await shipmentTrackingCacheRepository.updateAtomic(
          { key: cacheKey(subject), fetchedAt: previous?.fetchedAt ?? null, $or: [{ refreshLeaseUntil: { $exists: false } }, { refreshLeaseUntil: { $lte: now } }] },
          {
            $set: {
              refreshToken: lease.token,
              refreshLeaseUntil: lease.expiresAt,
              ...(!previous?.lastGood ? { expiresAt: new Date(now.getTime() + CACHE_RETENTION_MS) } : {}),
            },
            ...(!previous ? { $setOnInsert: { provider: subject.provider, trackingNumber: subject.trackingNumber } } : {}),
            ...(previous?.lastGood ? { $unset: { expiresAt: "" } } : {}),
          },
          { upsert: !previous, skipThrowError: true },
        );
        return claimed !== null;
      } catch (error) {
        if (isDuplicateKey(error)) return false;
        throw error;
      }
    },

    async save(subject, lease, record, previous) {
      const $set: Record<string, unknown> = { lastOutcome: record.lastOutcome, fetchedAt: record.fetchedAt };
      const $unset: Record<string, string> = { refreshToken: "", refreshLeaseUntil: "" };
      if (record.unavailableReason) $set.unavailableReason = record.unavailableReason;
      else $unset.unavailableReason = "";
      if (record.deliveredAt) $set.deliveredAt = record.deliveredAt;
      else $unset.deliveredAt = "";

      if (record.lastGood) {
        $unset.expiresAt = "";
        if (record.lastOutcome === "found") {
          $set["lastGood.fetchedAt"] = record.lastGood.fetchedAt;
          if (!isDeepStrictEqual(previous?.lastGood?.tracking, record.lastGood.tracking)) {
            $set["lastGood.tracking"] = record.lastGood.tracking;
          }
        }
      } else {
        $set.expiresAt = new Date(record.fetchedAt.getTime() + CACHE_RETENTION_MS);
      }

      const saved = await shipmentTrackingCacheRepository.updateAtomic(
        { key: cacheKey(subject), refreshToken: lease.token, refreshLeaseUntil: { $gt: record.fetchedAt } },
        { $set, $unset },
        { skipThrowError: true },
      );
      if (!saved) throw new Error("Shipment tracking refresh lease expired");
    },

    async claimManualRefresh(subject, now, windowMs) {
      try {
        const claimed = await shipmentTrackingCacheRepository.updateAtomic(
          { key: cacheKey(subject), $or: [{ lastManualRefreshAt: { $exists: false } }, { lastManualRefreshAt: { $lte: new Date(now.getTime() - windowMs) } }] },
          { $set: { lastManualRefreshAt: now }, $setOnInsert: { provider: subject.provider, trackingNumber: subject.trackingNumber, expiresAt: new Date(now.getTime() + CACHE_RETENTION_MS) } },
          { upsert: true, skipThrowError: true },
        );
        return claimed !== null;
      } catch (error) {
        if (isDuplicateKey(error)) return false;
        throw error;
      }
    },
  };
}

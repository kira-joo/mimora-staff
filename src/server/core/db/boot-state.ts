import type { Db } from "mongodb";

/**
 * "Has this DEPLOYMENT already done its once-only startup work?" — a marker in the database.
 *
 * A serverless platform starts a new instance per cold start, and every instance used to repeat the work that only
 * needs doing once per deployment: one `listIndexes` for each of ~100 models, the permission reconcile (~170
 * permissions), the default-role seed. None of it changes between instances of the same deployment, so the first
 * instance does it and writes a marker; the others read one small document and skip it. The marker also expires after
 * `BOOT_STATE_MAX_AGE_MS`, so a database that drifted under a long-lived deployment (an index dropped by hand) is
 * re-verified within a day instead of never.
 *
 * ## What is NOT gated here
 *
 * `assertStoreIdentity` — the store-identity guard — runs on every connect, always. It is a refusal to touch another
 * store's data, and an optimisation must never sit next to that.
 *
 * ## No deployment key, no skipping
 *
 * The key is Vercel's deployment id (or, failing that, the commit SHA). Without one — local development, CI, the test
 * runner, any non-Vercel host — nothing can say "same deployment", so every boot runs the full work exactly as it did
 * before this module existed.
 *
 * ## Why a raw collection
 *
 * `bootstate` is deliberately not a Mongoose model and not in the model registry: it must not be indexed, swept or
 * migrated by the machinery whose startup it gates. Documents are `{ _id: <step>, deploymentKey, verifiedAt }`,
 * upserted by `_id`, so two instances finishing together cannot create two of them.
 *
 * ## Forcing a re-check
 *
 * Delete the `bootstate` documents (`db.bootstate.deleteMany({})`): the next instance to start redoes the work and
 * writes new ones. See `docs/deployment.md`.
 */
export const BOOT_STATE_COLLECTION = "bootstate";
export const BOOT_STATE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export type BootStep = "indexes" | "access-control";

export interface BootStateDoc {
  _id: BootStep;
  deploymentKey: string;
  verifiedAt: Date;
}

type Env = Record<string, string | undefined>;

/** The id of the running deployment, or `null` when there is none to compare (then nothing is ever skipped). */
export function deploymentKey(env: Env): string | null {
  return env.VERCEL_DEPLOYMENT_ID || env.VERCEL_GIT_COMMIT_SHA || null;
}

/**
 * Fresh means: there IS a key, the marker was written by this very deployment, and it is younger than `maxAgeMs`
 * (a timestamp further in the future than that is as untrustworthy as an old one, so it is not fresh either).
 */
export function isFresh(doc: Pick<BootStateDoc, "deploymentKey" | "verifiedAt"> | null | undefined, key: string | null, now: Date, maxAgeMs: number): boolean {
  if (!key || !doc || doc.deploymentKey !== key) return false;
  const age = now.getTime() - new Date(doc.verifiedAt).getTime();
  return Number.isFinite(age) && age < maxAgeMs && age > -maxAgeMs;
}

export async function readBootStep(db: Db, step: BootStep): Promise<BootStateDoc | null> {
  return db.collection<BootStateDoc>(BOOT_STATE_COLLECTION).findOne({ _id: step });
}

/** Upsert by `_id`: re-marking replaces the key and time; concurrent markers cannot produce a second document. */
export async function markBootStep(db: Db, step: BootStep, key: string, now: Date): Promise<void> {
  await db.collection<BootStateDoc>(BOOT_STATE_COLLECTION).updateOne({ _id: step }, { $set: { deploymentKey: key, verifiedAt: now } }, { upsert: true });
}

/**
 * The marker for `step` when it is still fresh for this deployment, else `null` (do the work).
 * An unreadable marker is "not fresh", never an error: failing to read an optimisation must not stop a boot.
 */
export async function freshBootStep(db: Db, step: BootStep, env: Env = process.env, now: Date = new Date()): Promise<BootStateDoc | null> {
  const key = deploymentKey(env);
  if (!key) return null;
  try {
    const doc = await readBootStep(db, step);
    return doc && isFresh(doc, key, now, BOOT_STATE_MAX_AGE_MS) ? doc : null;
  } catch (error) {
    console.warn(`[boot] could not read the "${step}" boot marker; doing the work:`, error);
    return null;
  }
}

/**
 * Records that `step` just succeeded for this deployment. Call only AFTER the work succeeded. A no-op without a
 * deployment key; a failed write is logged and ignored — the work is done, and the next instance merely repeats it.
 */
export async function recordBootStep(db: Db, step: BootStep, env: Env = process.env, now: Date = new Date()): Promise<void> {
  const key = deploymentKey(env);
  if (!key) return;
  try {
    await markBootStep(db, step, key, now);
  } catch (error) {
    console.warn(`[boot] could not write the "${step}" boot marker; the next instance will repeat the work:`, error);
  }
}

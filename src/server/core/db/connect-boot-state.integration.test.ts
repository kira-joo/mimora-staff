import mongoose from "mongoose";
import { MongoClient, type Db } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { BOOT_STATE_COLLECTION, BOOT_STATE_MAX_AGE_MS, freshBootStep, markBootStep, readBootStep, recordBootStep } from "./boot-state";
import { connectToDatabase } from "./connect";
import { ensureIndexes } from "./ensure-indexes";
import { ALL_MODELS } from "./model-registry";

// `connect.ts` imports `./ensure-indexes` only when the work will run; this wraps the real function so a run is both
// observable and still real (or stubbed, per test).
vi.mock("./ensure-indexes", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./ensure-indexes")>();
  return { ...actual, ensureIndexes: vi.fn(actual.ensureIndexes) };
});

/*
 * The once-per-deployment boot marker, through the real `connectToDatabase` against a real replica set. One throwaway
 * database (`store-platform-staff-test-boot`, dropped before use); each "instance" is a fresh process as far as the
 * connection memo goes, which is what a new serverless instance has.
 */
process.env.MONGODB_URI ??= "mongodb://localhost:27020/store-platform-staff-test?replicaSet=rs0&directConnection=true";
process.env.STAFF_JWT_SECRET ??= "test-staff-secret-at-least-32-characters-long";
process.env.CUSTOMER_JWT_SECRET ??= "test-customer-secret-at-least-32-characters-long";

const DB_NAME = "store-platform-staff-test-boot";
const ensure = vi.mocked(ensureIndexes);

let client: MongoClient;
let db: Db;

const cacheOf = () => (globalThis as unknown as { __storePlatformStaffMongoose: { connection: unknown; promise: unknown } }).__storePlatformStaffMongoose;
/** A new serverless instance: no cached connection, no memoised promise. */
async function newInstance(env: { deploymentId?: string; sha?: string; storeId?: string } = {}) {
  await mongoose.disconnect();
  cacheOf().connection = null;
  cacheOf().promise = null;
  vi.stubEnv("MONGODB_DB", DB_NAME);
  vi.stubEnv("VERCEL_DEPLOYMENT_ID", env.deploymentId ?? "");
  vi.stubEnv("VERCEL_GIT_COMMIT_SHA", env.sha ?? "");
  vi.stubEnv("STORE_ID", env.storeId ?? "");
  return connectToDatabase();
}
const marker = (step: "indexes" | "access-control") => db.collection(BOOT_STATE_COLLECTION).findOne({ _id: step as never });

beforeAll(async () => {
  client = new MongoClient(process.env.MONGODB_URI!, { serverSelectionTimeoutMS: 10_000 });
  await client.connect();
  db = client.db(DB_NAME);
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await mongoose.disconnect();
  await client.db(DB_NAME).dropDatabase();
  await client.close();
});
beforeEach(async () => {
  await db.dropDatabase();
  ensure.mockClear();
  ensure.mockImplementation(async () => undefined); // stubbed by default; the first test runs the real one
});

describe("connectToDatabase and the once-per-deployment index check", () => {
  it("with a deployment key: the first connect builds and verifies the indexes and writes the marker; the second skips", async () => {
    const real = (await vi.importActual<typeof import("./ensure-indexes")>("./ensure-indexes")).ensureIndexes;
    ensure.mockImplementation(real);

    await newInstance({ deploymentId: "dpl_A" });

    expect(ensure).toHaveBeenCalledTimes(1);
    const written = await marker("indexes");
    expect(written).toMatchObject({ _id: "indexes", deploymentKey: "dpl_A" });
    expect(Date.now() - (written!.verifiedAt as Date).getTime()).toBeLessThan(60_000);
    // The real check really ran: a declared unique index exists.
    expect((await db.collection("customers").indexes()).some((index) => index.unique)).toBe(true);

    ensure.mockClear();
    await newInstance({ deploymentId: "dpl_A" });
    expect(ensure).not.toHaveBeenCalled();
    expect(await db.collection(BOOT_STATE_COLLECTION).countDocuments({ _id: "indexes" as never })).toBe(1);
  });

  it("a different deployment key runs the check again and takes over the marker", async () => {
    await newInstance({ deploymentId: "dpl_A" });
    ensure.mockClear();

    await newInstance({ deploymentId: "dpl_B" });

    expect(ensure).toHaveBeenCalledTimes(1);
    expect(await marker("indexes")).toMatchObject({ deploymentKey: "dpl_B" });
    expect(await db.collection(BOOT_STATE_COLLECTION).countDocuments({})).toBe(1);
  });

  it("the commit sha is the key when there is no deployment id", async () => {
    await newInstance({ sha: "abc123" });
    expect(await marker("indexes")).toMatchObject({ deploymentKey: "abc123" });
    ensure.mockClear();
    await newInstance({ sha: "abc123" });
    expect(ensure).not.toHaveBeenCalled();
  });

  it("without a deployment key it always runs the check and never writes a marker", async () => {
    await newInstance();
    await newInstance();

    expect(ensure).toHaveBeenCalledTimes(2);
    expect(await db.collection(BOOT_STATE_COLLECTION).countDocuments({})).toBe(0);
  });

  it("a marker older than 24 hours is re-verified", async () => {
    await newInstance({ deploymentId: "dpl_A" });
    await db.collection(BOOT_STATE_COLLECTION).updateOne({ _id: "indexes" as never }, { $set: { verifiedAt: new Date(Date.now() - BOOT_STATE_MAX_AGE_MS - 60_000) } });
    ensure.mockClear();

    await newInstance({ deploymentId: "dpl_A" });

    expect(ensure).toHaveBeenCalledTimes(1);
    expect(Date.now() - ((await marker("indexes"))!.verifiedAt as Date).getTime()).toBeLessThan(60_000);
  });

  it("a failed check writes no marker, refuses the connection, and the next instance retries", async () => {
    ensure.mockRejectedValueOnce(new Error("an index is missing"));

    await expect(newInstance({ deploymentId: "dpl_A" })).rejects.toThrow("an index is missing");
    expect(await marker("indexes")).toBeNull();

    ensure.mockClear();
    await newInstance({ deploymentId: "dpl_A" });
    expect(ensure).toHaveBeenCalledTimes(1);
    expect(await marker("indexes")).toMatchObject({ deploymentKey: "dpl_A" });
  });

  it("the store-identity guard still runs on every connect, however fresh the marker", async () => {
    // A fresh boot marker for this deployment, in a database that carries no store-identity marker at all.
    await markBootStep(db, "indexes", "dpl_A", new Date());

    await expect(newInstance({ deploymentId: "dpl_A", storeId: "mimora" })).rejects.toThrow(/store/i);

    expect(ensure).not.toHaveBeenCalled();
  });
});

describe("boot-state helpers against a real collection", () => {
  it("round-trips a step, upserts by _id, and keeps steps apart", async () => {
    const at = new Date("2026-12-09T10:00:00.000Z");
    await markBootStep(db, "access-control", "dpl_A", at);
    await markBootStep(db, "access-control", "dpl_B", new Date(at.getTime() + 1000));
    await markBootStep(db, "indexes", "dpl_B", at);

    expect(await db.collection(BOOT_STATE_COLLECTION).countDocuments({})).toBe(2);
    expect(await readBootStep(db, "access-control")).toMatchObject({ deploymentKey: "dpl_B" });
    expect(await readBootStep(db, "indexes")).toMatchObject({ deploymentKey: "dpl_B", verifiedAt: at });
  });

  it("freshBootStep is null without a key and recordBootStep writes nothing without one", async () => {
    await recordBootStep(db, "access-control", {});
    expect(await readBootStep(db, "access-control")).toBeNull();

    await recordBootStep(db, "access-control", { VERCEL_DEPLOYMENT_ID: "dpl_A" });
    expect(await freshBootStep(db, "access-control", {})).toBeNull();
    expect(await freshBootStep(db, "access-control", { VERCEL_DEPLOYMENT_ID: "dpl_other" })).toBeNull();
    expect(await freshBootStep(db, "access-control", { VERCEL_DEPLOYMENT_ID: "dpl_A" })).toMatchObject({ _id: "access-control", deploymentKey: "dpl_A" });
  });

  it("concurrent markers leave exactly one document", async () => {
    await Promise.all(Array.from({ length: 8 }, (_, index) => recordBootStep(db, "indexes", { VERCEL_DEPLOYMENT_ID: `dpl_${index}` })));
    expect(await db.collection(BOOT_STATE_COLLECTION).countDocuments({})).toBe(1);
  });

  it("the collection is not a registered model", () => {
    expect(ALL_MODELS.map((model) => model.collection.collectionName)).not.toContain(BOOT_STATE_COLLECTION);
  });
});

import mongoose from "mongoose";
import { MongoClient, type Db } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { BOOT_STATE_COLLECTION } from "./server/core/db/boot-state";
import { PermissionModel, RoleModel } from "./server/core/authorization/role.model";

/*
 * `register()`'s database steps are once per deployment: the permission reconcile and the role seed run on the first
 * boot of a deployment and are skipped (with one log line) on the next, run again for a new deployment or with no
 * deployment key, and a failed run leaves no marker. Throwaway database; each call stands for a new instance.
 */
process.env.MONGODB_URI ??= "mongodb://localhost:27020/store-platform-staff-test?replicaSet=rs0&directConnection=true";
process.env.STAFF_JWT_SECRET ??= "test-staff-secret-at-least-32-characters-long";
process.env.CUSTOMER_JWT_SECRET ??= "test-customer-secret-at-least-32-characters-long";

const DB_NAME = "store-platform-staff-test-boot-register";
const SKIPPED = /\[boot\] access control verified for this deployment at \S+ — skipped/;

let client: MongoClient;
let db: Db;
let log: ReturnType<typeof vi.spyOn>;

const cacheOf = () => (globalThis as unknown as { __storePlatformStaffMongoose?: { connection: unknown; promise: unknown } }).__storePlatformStaffMongoose;
async function bootInstance(deploymentId: string) {
  await mongoose.disconnect();
  const cache = cacheOf();
  if (cache) {
    cache.connection = null;
    cache.promise = null;
  }
  vi.stubEnv("NEXT_RUNTIME", "nodejs");
  vi.stubEnv("MONGODB_DB", DB_NAME);
  vi.stubEnv("VERCEL_DEPLOYMENT_ID", deploymentId);
  vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "");
  vi.stubEnv("STORE_ID", "");
  const { register } = await import("./instrumentation");
  await register();
}
const logged = () => log.mock.calls.map((call: unknown[]) => String(call[0]));

beforeAll(async () => {
  client = new MongoClient(process.env.MONGODB_URI!, { serverSelectionTimeoutMS: 10_000 });
  await client.connect();
  db = client.db(DB_NAME);
});
afterAll(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await mongoose.disconnect();
  await client.db(DB_NAME).dropDatabase();
  await client.close();
});
beforeEach(async () => {
  await mongoose.disconnect();
  await db.dropDatabase();
  vi.restoreAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  log = vi.spyOn(console, "log").mockImplementation(() => undefined);
});

describe("register() — access-control startup work is once per deployment", () => {
  it("first boot of a deployment does the work and marks it; the next instance skips it with one log line", async () => {
    await bootInstance("dpl_A");

    expect(await db.collection(BOOT_STATE_COLLECTION).findOne({ _id: "access-control" as never })).toMatchObject({ deploymentKey: "dpl_A" });
    expect(logged().some((line: string) => line.startsWith("[permissions] synced"))).toBe(true);
    expect(logged().some((line: string) => SKIPPED.test(line))).toBe(false);
    const permissions = await PermissionModel.countDocuments({});
    expect(permissions).toBeGreaterThan(0);
    expect(await RoleModel.countDocuments({})).toBeGreaterThan(0);

    // The skipped boot must not be what keeps permissions in place: wipe one and prove the second boot did not run the reconcile.
    log.mockClear();
    await PermissionModel.deleteMany({});
    await bootInstance("dpl_A");

    expect(logged().filter((line: string) => SKIPPED.test(line))).toHaveLength(1);
    expect(logged().some((line: string) => line.startsWith("[permissions] synced"))).toBe(false);
    expect(await PermissionModel.countDocuments({})).toBe(0);
  });

  it("a new deployment runs the work again and repairs what drifted", async () => {
    await bootInstance("dpl_A");
    await PermissionModel.deleteMany({});
    log.mockClear();

    await bootInstance("dpl_B");

    expect(logged().some((line: string) => line.startsWith("[permissions] synced"))).toBe(true);
    expect(await PermissionModel.countDocuments({})).toBeGreaterThan(0);
    expect(await db.collection(BOOT_STATE_COLLECTION).findOne({ _id: "access-control" as never })).toMatchObject({ deploymentKey: "dpl_B" });
  });

  it("deleting the markers forces a re-check", async () => {
    await bootInstance("dpl_A");
    await PermissionModel.deleteMany({});
    await db.collection(BOOT_STATE_COLLECTION).deleteMany({});

    await bootInstance("dpl_A");

    expect(await PermissionModel.countDocuments({})).toBeGreaterThan(0);
  });

  it("without a deployment key every boot does the work and no marker is written", async () => {
    await bootInstance("");
    await PermissionModel.deleteMany({});
    log.mockClear();

    await bootInstance("");

    expect(await PermissionModel.countDocuments({})).toBeGreaterThan(0);
    expect(logged().some((line: string) => SKIPPED.test(line))).toBe(false);
    expect(await db.collection(BOOT_STATE_COLLECTION).countDocuments({})).toBe(0);
  });
});

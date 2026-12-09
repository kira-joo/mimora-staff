import { describe, expect, it } from "vitest";
import { BOOT_STATE_MAX_AGE_MS, deploymentKey, isFresh } from "./boot-state";

const NOW = new Date("2026-12-09T12:00:00.000Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const doc = (verifiedAt: Date, key = "dpl_1") => ({ deploymentKey: key, verifiedAt });

describe("deploymentKey", () => {
  it("prefers the deployment id, then the commit sha, else null", () => {
    expect(deploymentKey({ VERCEL_DEPLOYMENT_ID: "dpl_1", VERCEL_GIT_COMMIT_SHA: "abc" })).toBe("dpl_1");
    expect(deploymentKey({ VERCEL_GIT_COMMIT_SHA: "abc" })).toBe("abc");
    expect(deploymentKey({})).toBeNull();
  });

  it("treats empty strings as absent", () => {
    expect(deploymentKey({ VERCEL_DEPLOYMENT_ID: "", VERCEL_GIT_COMMIT_SHA: "" })).toBeNull();
    expect(deploymentKey({ VERCEL_DEPLOYMENT_ID: "", VERCEL_GIT_COMMIT_SHA: "abc" })).toBe("abc");
  });
});

describe("isFresh", () => {
  it("is fresh for the same deployment inside the max age", () => {
    expect(isFresh(doc(ago(60_000)), "dpl_1", NOW, BOOT_STATE_MAX_AGE_MS)).toBe(true);
    expect(isFresh(doc(ago(BOOT_STATE_MAX_AGE_MS - 1)), "dpl_1", NOW, BOOT_STATE_MAX_AGE_MS)).toBe(true);
  });

  it("is not fresh for a different deployment", () => {
    expect(isFresh(doc(ago(1_000), "dpl_old"), "dpl_1", NOW, BOOT_STATE_MAX_AGE_MS)).toBe(false);
  });

  it("is never fresh without a deployment key", () => {
    expect(isFresh(doc(ago(1_000)), null, NOW, BOOT_STATE_MAX_AGE_MS)).toBe(false);
    expect(isFresh(doc(ago(1_000), ""), "" as unknown as null, NOW, BOOT_STATE_MAX_AGE_MS)).toBe(false);
  });

  it("is not fresh once expired (the boundary included)", () => {
    expect(isFresh(doc(ago(BOOT_STATE_MAX_AGE_MS)), "dpl_1", NOW, BOOT_STATE_MAX_AGE_MS)).toBe(false);
    expect(isFresh(doc(ago(BOOT_STATE_MAX_AGE_MS + 1)), "dpl_1", NOW, BOOT_STATE_MAX_AGE_MS)).toBe(false);
  });

  it("is not fresh when there is no marker", () => {
    expect(isFresh(null, "dpl_1", NOW, BOOT_STATE_MAX_AGE_MS)).toBe(false);
    expect(isFresh(undefined, "dpl_1", NOW, BOOT_STATE_MAX_AGE_MS)).toBe(false);
  });

  it("tolerates a little clock skew but not a timestamp from the far future, nor an invalid one", () => {
    expect(isFresh(doc(ago(-5_000)), "dpl_1", NOW, BOOT_STATE_MAX_AGE_MS)).toBe(true);
    expect(isFresh(doc(ago(-BOOT_STATE_MAX_AGE_MS)), "dpl_1", NOW, BOOT_STATE_MAX_AGE_MS)).toBe(false);
    expect(isFresh(doc(new Date("nonsense")), "dpl_1", NOW, BOOT_STATE_MAX_AGE_MS)).toBe(false);
  });

  it("the max age is 24 hours", () => {
    expect(BOOT_STATE_MAX_AGE_MS).toBe(86_400_000);
  });
});

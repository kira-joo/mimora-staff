import { describe, expect, it } from "vitest";
import {
  confirmGateNote, depositFieldsOf, depositRows, pendingProofOf, proofAmountsLine, refundCapNote, rejectBody,
  remainingBalanceNote, verifyAmountDefault, verifyAmountError, verifyBody,
} from "./deposit-display";

const money = (value: string) => `EGP ${value}`;

const stamped = (overrides: Partial<NonNullable<ReturnType<typeof depositFieldsOf>>> = {}) => ({
  policy: "DEPOSIT_50_V1" as const, depositRequired: "105.00", amountReceived: "0.00", depositOutstanding: "105.00",
  remainingBalance: "210.00", overpaid: "0.00", depositMet: false, ...overrides,
});

describe("depositFieldsOf", () => {
  it("is undefined for a legacy payment (no policy) — the one place legacy and stamped are told apart", () => {
    expect(depositFieldsOf({})).toBeUndefined();
    expect(depositFieldsOf(undefined)).toBeUndefined();
    // Legacy methods carry none of the fields, even if a stray one were present.
    expect(depositFieldsOf({ depositRequired: "105.00" })).toBeUndefined();
  });

  it("reads a stamped payment, defaulting any missing figure to zero", () => {
    expect(depositFieldsOf(stamped())).toEqual(stamped());
    expect(depositFieldsOf({ policy: "DEPOSIT_50_V1" })).toMatchObject({ depositRequired: "0.00", amountReceived: "0.00", depositMet: false });
  });
});

describe("depositRows", () => {
  it("lists total, deposit required, received, outstanding and remaining balance in reading order", () => {
    const rows = depositRows(stamped(), "210.00");
    expect(rows.map((r) => r.key)).toEqual(["total", "depositRequired", "amountReceived", "depositOutstanding", "remainingBalance"]);
    expect(rows.map((r) => r.label)).toEqual(["Order total", "Deposit required", "Amount received", "Deposit outstanding", "Remaining balance"]);
  });

  it("emphasises the outstanding deposit only while the deposit is unmet", () => {
    expect(depositRows(stamped(), "210.00").find((r) => r.key === "depositOutstanding")?.emphasis).toBe(true);
    expect(depositRows(stamped({ depositMet: true, amountReceived: "105.00", depositOutstanding: "0.00" }), "210.00").find((r) => r.key === "depositOutstanding")?.emphasis).toBe(false);
  });

  it("adds an Overpaid row only when money beyond the total was verified", () => {
    expect(depositRows(stamped(), "210.00").some((r) => r.key === "overpaid")).toBe(false);
    const rows = depositRows(stamped({ amountReceived: "250.00", overpaid: "40.00", remainingBalance: "0.00", depositMet: true }), "210.00");
    expect(rows.at(-1)).toEqual({ key: "overpaid", label: "Overpaid", amount: "40.00" });
  });
});

describe("confirmGateNote", () => {
  it("says what Confirm needs while the deposit is unmet, with what is verified so far", () => {
    expect(confirmGateNote(stamped({ amountReceived: "50.00" }), money)).toBe("Confirm needs the EGP 105.00 deposit verified (EGP 50.00 verified so far).");
  });
  it("says nothing once the deposit is met, and nothing for a legacy order", () => {
    expect(confirmGateNote(stamped({ depositMet: true, amountReceived: "105.00" }), money)).toBeUndefined();
    expect(confirmGateNote(undefined, money)).toBeUndefined();
  });
});

describe("remainingBalanceNote", () => {
  it("is informational: requested before shipping, never a block", () => {
    const note = remainingBalanceNote(stamped({ depositMet: true, amountReceived: "105.00", remainingBalance: "105.00" }), money)!;
    expect(note).toContain("EGP 105.00");
    expect(note).toContain("before shipping");
    expect(note).toContain("does not block");
  });
  it("is absent when nothing remains, and for a legacy order", () => {
    expect(remainingBalanceNote(stamped({ remainingBalance: "0.00" }), money)).toBeUndefined();
    expect(remainingBalanceNote(undefined, money)).toBeUndefined();
  });
});

describe("pendingProofOf / verifyAmountDefault", () => {
  it("finds the one SUBMITTED proof", () => {
    const proofs = [{ proofId: "a", status: "VERIFIED" }, { proofId: "b", status: "SUBMITTED" }, { proofId: "c", status: "REJECTED" }];
    expect(pendingProofOf(proofs)?.proofId).toBe("b");
    expect(pendingProofOf(proofs.slice(0, 1))).toBeUndefined();
    expect(pendingProofOf(undefined)).toBeUndefined();
  });
  it("prefills the verified amount with the customer's claim, else empty", () => {
    expect(verifyAmountDefault({ amountClaimed: "105.00" })).toBe("105.00");
    expect(verifyAmountDefault({})).toBe("");
    expect(verifyAmountDefault(undefined)).toBe("");
  });
});

describe("verifyAmountError", () => {
  it.each(["105", "105.5", "0.01", "210.00", " 50 "])("accepts %j against a 210.00 total", (raw) => {
    expect(verifyAmountError(raw, "210.00")).toBeUndefined();
  });
  it.each(["", "abc", "-5", "1.234", "1,000", "0", "0.00"])("refuses %j", (raw) => {
    expect(verifyAmountError(raw, "210.00")).toBeDefined();
  });
  it("refuses more than the order total, decimally (no float slip at the boundary)", () => {
    expect(verifyAmountError("210.01", "210.00")).toMatch(/more than the order total/);
    expect(verifyAmountError("0.30", "0.30")).toBeUndefined();
  });
});

describe("request bodies", () => {
  it("verify sends the receipt and the trimmed amount", () => {
    expect(verifyBody("p1", " 105.00 ")).toEqual({ proofId: "p1", amount: "105.00" });
  });
  it("reject sends the proof only when there is one (a legacy order sends the reason alone)", () => {
    expect(rejectBody(" blurry ", "p1")).toEqual({ reason: "blurry", proofId: "p1" });
    expect(rejectBody(" blurry ", undefined)).toEqual({ reason: "blurry" });
  });
});

describe("proofAmountsLine / refundCapNote", () => {
  it("shows the claim and the verified figure, and nothing for a legacy proof", () => {
    expect(proofAmountsLine({ amountClaimed: "105.00", amountVerified: "100.00" }, money)).toBe("Customer says EGP 105.00 · verified EGP 100.00");
    expect(proofAmountsLine({ amountClaimed: "105.00" }, money)).toBe("Customer says EGP 105.00");
    expect(proofAmountsLine({}, money)).toBeUndefined();
  });
  it("caps refunds at what was received for a deposit order only", () => {
    expect(refundCapNote(stamped({ amountReceived: "105.00" }), money)).toContain("EGP 105.00 has been received");
    expect(refundCapNote(undefined, money)).toBeUndefined();
  });
});

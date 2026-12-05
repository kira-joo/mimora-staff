import { describe, expect, it } from "vitest";
import { isCheckoutMethod, validatePaymentMethodsForSave } from "./checkout-method";

const good = { method: "INSTAPAY", enabled: true, requiresProof: true, requiresProviderIntegration: false };

describe("isCheckoutMethod — the one rule for 'a new order may be placed with this method'", () => {
  it("accepts INSTAPAY and VODAFONE_CASH when enabled, proof-required and provider-free", () => {
    expect(isCheckoutMethod(good)).toBe(true);
    expect(isCheckoutMethod({ ...good, method: "VODAFONE_CASH" })).toBe(true);
    expect(isCheckoutMethod({ ...good, requiresProviderIntegration: undefined })).toBe(true);
  });

  it("refuses COD even when its row is enabled and requires proof", () => {
    expect(isCheckoutMethod({ ...good, method: "COD" })).toBe(false);
    expect(isCheckoutMethod({ method: "COD", enabled: true, requiresProof: false })).toBe(false);
  });

  it("refuses an unknown or differently-cased key", () => {
    expect(isCheckoutMethod({ ...good, method: "WALLET_TRANSFER" })).toBe(false);
    expect(isCheckoutMethod({ ...good, method: "instapay" })).toBe(false);
    expect(isCheckoutMethod({ ...good, method: "" })).toBe(false);
  });

  it("refuses a disabled method, a missing enabled flag, and a method that needs no proof", () => {
    expect(isCheckoutMethod({ ...good, enabled: false })).toBe(false);
    expect(isCheckoutMethod({ ...good, enabled: undefined })).toBe(false);
    expect(isCheckoutMethod({ ...good, requiresProof: false })).toBe(false);
    expect(isCheckoutMethod({ ...good, requiresProof: undefined })).toBe(false);
  });

  it("refuses a provider-integrated method", () => {
    expect(isCheckoutMethod({ ...good, requiresProviderIntegration: true })).toBe(false);
  });
});

describe("validatePaymentMethodsForSave — settings PUT invariants", () => {
  const row = { ...good, destination: { number: "01000000000" } };

  it("accepts a well-formed enabled method (number or handle) and any disabled row, COD included", () => {
    expect(validatePaymentMethodsForSave([row])).toEqual([]);
    expect(validatePaymentMethodsForSave([{ ...row, destination: { handle: "name@instapay" } }])).toEqual([]);
    expect(validatePaymentMethodsForSave([{ method: "COD", enabled: false, requiresProof: false }])).toEqual([]);
    expect(validatePaymentMethodsForSave([{ method: "ANYTHING", enabled: false }])).toEqual([]);
  });

  it("treats a missing enabled flag as disabled", () => {
    expect(validatePaymentMethodsForSave([{ method: "COD", requiresProof: false }])).toEqual([]);
  });

  it("refuses an enabled method that is not accepted, naming the row", () => {
    expect(validatePaymentMethodsForSave([row, { ...row, method: "COD" }])).toEqual([{ field: "methods.1.enabled", messages: [expect.stringContaining("COD cannot be enabled")] }]);
  });

  it("refuses an enabled method without proof, with a provider, or without a destination", () => {
    expect(validatePaymentMethodsForSave([{ ...row, requiresProof: false }]).map((v) => v.field)).toEqual(["methods.0.requiresProof"]);
    expect(validatePaymentMethodsForSave([{ ...row, requiresProviderIntegration: true }]).map((v) => v.field)).toEqual(["methods.0.requiresProviderIntegration"]);
    expect(validatePaymentMethodsForSave([{ ...row, destination: undefined }]).map((v) => v.field)).toEqual(["methods.0.destination"]);
    expect(validatePaymentMethodsForSave([{ ...row, destination: { number: "  ", handle: "" } }]).map((v) => v.field)).toEqual(["methods.0.destination"]);
  });

  it("reports every violation of every row at once", () => {
    const fields = validatePaymentMethodsForSave([{ method: "COD", enabled: true }, { ...row, destination: {} }]).map((v) => v.field);
    expect(fields).toEqual(["methods.0.enabled", "methods.0.requiresProof", "methods.0.destination", "methods.1.destination"]);
  });
});

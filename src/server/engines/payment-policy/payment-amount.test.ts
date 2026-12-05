import { ValidationFailedError } from "@kira-joo/backend-toolkit-core";
import { toMoney } from "@kira-joo/toolkit-common";
import { describe, expect, it } from "vitest";
import { parsePaymentAmount } from "./payment-amount";

const total = toMoney("200.00");
const parse = (raw: unknown) => parsePaymentAmount(raw, total, "amount");

describe("parsePaymentAmount", () => {
  it("accepts a positive decimal string up to the total, with at most two places", () => {
    expect(parse("100").toFixed(2)).toBe("100.00");
    expect(parse("0.01").toFixed(2)).toBe("0.01");
    expect(parse("199.99").toFixed(2)).toBe("199.99");
    expect(parse(" 200.00 ").toFixed(2)).toBe("200.00");
  });

  it.each([undefined, null, "", "abc", "-5", "1e3", "1,000", "10.123", 100, "0", "0.00", "200.01", "$5"])("refuses %s as a field error on `amount`", (raw) => {
    try {
      parse(raw);
      throw new Error("expected a refusal");
    } catch (error) {
      expect(error).toBeInstanceOf(ValidationFailedError);
      expect((error as ValidationFailedError).validationErrors.map((e) => e.field)).toEqual(["amount"]);
    }
  });
});

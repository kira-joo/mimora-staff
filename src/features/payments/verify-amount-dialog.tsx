"use client";

import { CustomButton } from "@kira-joo/frontend-toolkit-tailwind/primitives";
import { DialogBody, type DialogContentProps } from "@kira-joo/frontend-toolkit-tailwind/dialog";
import { CustomInput } from "@kira-joo/frontend-toolkit-tailwind/inputs";
import { useState } from "react";
import { useStoreFormat } from "src/common/format/store-format";
import { verifyAmountError } from "./deposit-display";

export interface VerifyAmountProps {
  orderNumber: string;
  /** The order total, decimal string — the most a verified amount can be. */
  orderTotal: string;
  /** What the customer says they sent; a suggestion only. */
  amountClaimed?: string;
  /** Amount received so far, shown so the reviewer sees the running total. */
  amountReceived: string;
}

/**
 * Verify one receipt on a deposit-policy order: staff type the amount that actually arrived (prefilled with the
 * customer's claim, which counts for nothing until they confirm it). Resolves with the amount string to send.
 * A legacy order is verified with a plain confirm and never opens this.
 */
export function VerifyAmountDialog({ orderNumber, orderTotal, amountClaimed, amountReceived, titleId, descriptionId, resolve, dismiss }: DialogContentProps<string> & VerifyAmountProps) {
  const { money } = useStoreFormat();
  const [amount, setAmount] = useState(amountClaimed ?? "");
  const [error, setError] = useState<string>();

  function submit() {
    const problem = verifyAmountError(amount, orderTotal);
    if (problem) {
      setError(problem);
      return;
    }
    resolve(amount.trim());
  }

  return (
    <DialogBody
      titleId={titleId}
      descriptionId={descriptionId}
      title={`Verify payment for ${orderNumber}`}
      description={`Enter the amount you saw arrive in the account. ${money(amountReceived)} has been verified so far; the order total is ${money(orderTotal)}.`}
      actions={
        <>
          <CustomButton variant="outline" onClick={dismiss}>
            Cancel
          </CustomButton>
          <CustomButton onClick={submit}>Verify payment</CustomButton>
        </>
      }
    >
      <CustomInput
        label="Amount verified"
        required
        inputMode="decimal"
        dir="ltr"
        className="st-figure"
        description={amountClaimed ? `The customer says they sent ${money(amountClaimed)} — only what you verify counts.` : "Only what you verify counts toward the deposit."}
        value={amount}
        error={error}
        onChange={(event) => {
          setAmount(event.target.value);
          if (error) setError(undefined);
        }}
      />
    </DialogBody>
  );
}

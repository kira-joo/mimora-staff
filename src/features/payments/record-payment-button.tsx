"use client";

import { requester } from "@kira-joo/frontend-toolkit-core";
import { DialogBody, useDialog, type DialogContentProps } from "@kira-joo/frontend-toolkit-tailwind/dialog";
import { CustomInput, CustomTextarea } from "@kira-joo/frontend-toolkit-tailwind/inputs";
import { CustomButton } from "@kira-joo/frontend-toolkit-tailwind/primitives";
import { CustomSelect } from "@kira-joo/frontend-toolkit-tailwind/select";
import { useState } from "react";
import type { OrderStatus, PaymentStatus } from "src/api/orders.endpoints";
import { recordPaymentEndpoint, type RecordPaymentBody } from "src/api/payments.endpoints";
import { CustomPermission } from "src/common/authorization/authorization-registry";
import { useActionKeys } from "src/common/feedback/idempotency-key";
import { runAction } from "src/common/feedback/run-action";
import { useStoreFormat } from "src/common/format/store-format";
import { usePermission } from "src/features/auth/use-permission";
import { paymentMethodLabel } from "src/features/status/status-vocabulary";
import { canRecordPayment } from "src/server/engines/order-state/order-state-machine";
import { MANUAL_PAYMENT_METHODS, MANUAL_PAYMENT_NOTE_MAX, manualPaymentNoteRequired } from "src/server/engines/payment-policy/manual-payment";
import { recordPaymentBody, recordPaymentErrors, type RecordPaymentLimits, type RecordPaymentValues } from "./record-payment-form";

const METHOD_OPTIONS = MANUAL_PAYMENT_METHODS.map((method) => ({ value: method, label: paymentMethodLabel(method) }));

/** What both places that offer the action know about an order: its page, and the order editor. */
export interface RecordableOrder {
  orderId: string;
  orderNumber: string;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  /** Whether the order was placed under the payment policy — only such an order can be paid in parts. */
  policy: boolean;
  total: string;
  /** What is still unpaid; the order total on a legacy order. */
  unpaid: string;
}

/**
 * "Record payment": staff confirm money themselves — cash, or a transfer they saw arrive — when the customer sent no
 * receipt. Offered only where the state machine has the step (`canRecordPayment`, the rule the API enforces) and to
 * staff holding Payment.verify. While a receipt waits for review it is not: that receipt is verified or rejected first.
 */
export function RecordPaymentButton({ order, onRecorded, disabled = false }: { order: RecordableOrder; onRecorded: () => void | Promise<void>; disabled?: boolean }) {
  const can = usePermission();
  const { openDialog } = useDialog();
  const keys = useActionKeys();
  const [pending, setPending] = useState(false);
  if (!can(CustomPermission.PAYMENT_VERIFY) || !canRecordPayment(order)) return null;

  async function record() {
    const outcome = await openDialog<typeof RecordPaymentDialog, RecordPaymentBody>({
      component: RecordPaymentDialog,
      props: { orderNumber: order.orderNumber, total: order.total, unpaid: order.unpaid, partial: order.policy },
    }).result;
    if (outcome.status !== "resolved") return;
    const body = outcome.value;
    // Paid in full or not, the unpaid figure is part of the action: the same part payment twice in a row is two payments.
    const scope = `record:${order.orderId}:${order.unpaid}:${JSON.stringify(body)}`;
    setPending(true);
    const ok = await runAction(() => requester(recordPaymentEndpoint, { params: { id: order.orderId }, body, headers: keys.headers(scope) }), "Payment recorded");
    setPending(false);
    if (ok) {
      keys.release(scope);
      await onRecorded();
    }
  }

  return (
    <CustomButton size="sm" onClick={record} loading={pending} disabled={disabled || pending}>
      Record payment
    </CustomButton>
  );
}

export function RecordPaymentDialog({ orderNumber, total, unpaid, partial, titleId, descriptionId, resolve, dismiss }: DialogContentProps<RecordPaymentBody> & RecordPaymentLimits & { orderNumber: string; total: string }) {
  const { money } = useStoreFormat();
  // The amount starts as everything still owed (the usual case); the method starts empty, so cash is never recorded by default.
  const [values, setValues] = useState<RecordPaymentValues>({ method: "", amount: unpaid, note: "" });
  const [errors, setErrors] = useState<ReturnType<typeof recordPaymentErrors>>({});
  const noteRequired = manualPaymentNoteRequired(values.method);

  function change(field: keyof RecordPaymentValues, value: string) {
    setValues((current) => ({ ...current, [field]: value }));
    setErrors((current) => ({ ...current, [field]: undefined, ...(field === "method" ? { note: undefined } : {}) }));
  }

  function submit() {
    const next = recordPaymentErrors(values, { unpaid, partial });
    setErrors(next);
    if (Object.keys(next).length === 0) resolve(recordPaymentBody(values));
  }

  return (
    <DialogBody
      titleId={titleId}
      descriptionId={descriptionId}
      title={`Record a payment for ${orderNumber}`}
      description={`Use this when you have the money but no receipt from the customer. ${money(unpaid)} of ${money(total)} is still unpaid.`}
      actions={
        <>
          <CustomButton variant="outline" onClick={dismiss}>
            Cancel
          </CustomButton>
          <CustomButton onClick={submit}>Record payment</CustomButton>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <CustomSelect<string>
          label="Paid by"
          required
          placeholder="Choose how it was paid"
          options={METHOD_OPTIONS}
          value={values.method}
          error={errors.method}
          onChange={(value) => change("method", String(value))}
        />
        <CustomInput
          label="Amount received"
          required
          inputMode="decimal"
          dir="ltr"
          className="st-figure"
          description={partial ? "Less than the full amount is fine — the rest stays unpaid." : "This order is paid as a whole."}
          value={values.amount}
          error={errors.amount}
          onChange={(event) => change("amount", event.target.value)}
        />
        <CustomTextarea
          label={noteRequired ? "Note" : "Note (optional)"}
          required={noteRequired}
          rows={2}
          maxLength={MANUAL_PAYMENT_NOTE_MAX}
          dir="auto"
          description="Staff only, e.g. who took the cash or the transfer number."
          value={values.note}
          error={errors.note}
          onChange={(event) => change("note", event.target.value)}
        />
      </div>
    </DialogBody>
  );
}

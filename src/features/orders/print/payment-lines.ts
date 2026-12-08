import type { InvoiceDocument } from "src/api/orders.endpoints";
import { paymentMethodLabel } from "src/features/status/status-vocabulary";

/**
 * The payment line of a packing slip: the method, never an amount. Only the legacy method key `COD` carries the courier
 * instruction to collect cash; every other method — including each method a deposit-policy order can have — names the
 * method alone, so a transfer order is never labelled as cash.
 */
export function packingSlipPaymentLine(paymentMethod: string): { text: string; emphasis: boolean } {
  return paymentMethod === "COD"
    ? { text: "Collect payment on delivery", emphasis: true }
    : { text: `Payment: ${paymentMethodLabel(paymentMethod)}`, emphasis: false };
}

/**
 * The extra invoice rows of an order placed under a payment policy, in print order: what staff verified and what is
 * still to pay. There is no "deposit required" row — the business has no deposit requirement. Empty for a legacy
 * invoice, whose payment section is the method and status line alone.
 */
export function invoicePaymentRows(payment: InvoiceDocument["payment"]): Array<{ label: string; amount: string }> {
  if (!payment.policy) return [];
  return [
    { label: "Amount received", amount: payment.amountReceived ?? "0.00" },
    { label: "Remaining balance", amount: payment.remainingBalance ?? "0.00" },
  ];
}

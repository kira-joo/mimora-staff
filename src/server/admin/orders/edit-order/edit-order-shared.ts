import { createHash } from "node:crypto";
import { ConflictError } from "@kira-joo/backend-toolkit-core";
import { ZERO, type Money } from "@kira-joo/toolkit-common";
import type { OrderLineSchema, OrderSchema } from "../../../commerce/order.schema";
import { stockMovementRepository } from "../../../core/repositories";
import { paymentSummary, policyPaymentStatus } from "../../../engines/payment-policy/payment-policy";

/**
 * Building blocks shared by the two order editors (`edit-order.ts`, the original quantity/address editor, and
 * `../admin-edit`, the full Admin Order Editor). One definition of "which statuses hold stock", of the payment
 * picture and of the stock-ledger check, so the two can never disagree about them.
 */
export const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/**
 * Only an order that still holds its stock and whose goods have not left moves stock when edited. For SHIPPED,
 * IN_TRANSIT, DELIVERED, COLLECTED and CANCELLED the lines and totals change on the order alone — the goods are with
 * the customer (or the stock was already returned when it was cancelled), so there is nothing to reserve or release.
 */
export const STOCK_EDIT_STATUSES: readonly OrderSchema["status"][] = ["PLACED", "CONFIRMED", "PROCESSING", "READY_FOR_PICKUP"];

export const holdsStock = (status: OrderSchema["status"]): boolean => STOCK_EDIT_STATUSES.includes(status);

/** Money amount as the wire carries it, or zero when the order does not carry one. */
export const amount = (value: Money | null | undefined): Money => value ?? ZERO;

/**
 * The payment picture of an order placed under the payment policy — before and after an edit, so the console can say
 * what is now outstanding. `amountReceived` is never touched by an edit.
 */
export function paymentBlock(order: Pick<OrderSchema, "total" | "payment">, status: OrderSchema["payment"]["status"]) {
  const amountReceived = amount(order.payment.amountReceived);
  const summary = paymentSummary({ total: order.total, amountReceived });
  return {
    paymentStatus: status,
    amountReceived: amountReceived.toFixed(2),
    remainingBalance: summary.remainingBalance.toFixed(2),
    overpaid: summary.overpaid.toFixed(2),
  };
}

/** The payment status the edit leaves: it follows the verified money against the new total when that can change. */
export function editedPaymentStatus(order: OrderSchema, nextTotal: Money): OrderSchema["payment"]["status"] {
  const settled = order.payment.status === "PARTIALLY_PAID" || order.payment.status === "VERIFIED";
  return settled
    ? policyPaymentStatus({ hasPendingProof: false, amountReceived: amount(order.payment.amountReceived), total: nextTotal, lastProofRejected: false })
    : order.payment.status;
}

/**
 * The stock ledger must agree with the order before stock is moved against it: for every variant about to change,
 * the order's own net sale movements equal the quantity its lines hold. Otherwise the original deductions cannot be
 * trusted and the edit is refused rather than moving stock on a guess.
 */
export async function verifyReservation(order: OrderSchema, previous: OrderLineSchema[], changed: ReadonlyArray<{ variantId: OrderLineSchema["variantId"] }>) {
  if (!changed.length) return;
  const movements = await stockMovementRepository.findAll({
    where: { orderId: order._id, variantId: { $in: changed.map((entry) => entry.variantId) } },
    select: { variantId: true, delta: true }, lean: true,
  });
  const balances = new Map<string, number>();
  for (const entry of movements) balances.set(String(entry.variantId), (balances.get(String(entry.variantId)) ?? 0) - entry.delta);
  for (const { variantId } of changed) {
    const quantity = previous.filter((line) => String(line.variantId) === String(variantId)).reduce((total, line) => total + line.quantity, 0);
    if ((balances.get(String(variantId)) ?? 0) !== quantity) throw new ConflictError("The original stock deductions cannot be verified for this order.");
  }
}

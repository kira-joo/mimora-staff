import type { OrderSchema } from "../../../commerce/order.schema";

export type OrderEditLock = "FULFILMENT_LOCKED" | "PAYMENT_LOCKED";

export function orderEditLock(order: { status: OrderSchema["status"]; payment: Pick<OrderSchema["payment"], "method" | "status"> & { provider?: unknown; verification?: unknown; refund?: unknown }; refundedTotal?: { toString(): string } | string }): OrderEditLock | undefined {
  if (!["PLACED", "CONFIRMED", "PROCESSING"].includes(order.status)) return "FULFILMENT_LOCKED";
  const payment = order.payment;
  if (payment.method !== "COD" || payment.status !== "NOT_REQUIRED" || payment.provider || payment.verification || payment.refund || Number(order.refundedTotal?.toString() ?? 0) > 0) {
    return "PAYMENT_LOCKED";
  }
}

export const orderEditLockMessage: Record<OrderEditLock, string> = {
  FULFILMENT_LOCKED: "Only placed, confirmed, or processing orders can be edited before handover.",
  PAYMENT_LOCKED: "Only unpaid cash-on-delivery orders can be edited. Existing payments and refunds cannot be adjusted or assigned an extra amount due.",
};

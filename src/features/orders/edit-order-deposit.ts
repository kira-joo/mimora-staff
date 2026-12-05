import { toMoney } from "@kira-joo/toolkit-common";
import type { EditableOrder, OrderEditQuote } from "src/api/order-edit.endpoints";

/*
 * What the edit dialog says about payment. Pure derivations over the server's before/after deposit blocks, so the
 * numbers shown are the server's, never recomputed here. A legacy order carries no `deposit`, so every function
 * answers `undefined` / false and the dialog shows exactly the totals it always did.
 */

type DepositPair = NonNullable<OrderEditQuote["deposit"]>;

export interface EditDepositView {
  depositBefore: string;
  depositAfter: string;
  depositChanged: boolean;
  /** Never changed by an edit — verified money stays what it was. */
  amountReceived: string;
  depositOutstanding: string;
  remainingBalance: string;
  overpaid: string;
  hasOverpaid: boolean;
  statusFrom: string;
  statusTo: string;
  /** e.g. a fully paid order whose total rose "will become Partially paid". */
  statusChanged: boolean;
}

export function editDepositView(deposit: DepositPair | undefined): EditDepositView | undefined {
  if (!deposit) return undefined;
  const { before, after } = deposit;
  return {
    depositBefore: before.depositRequired,
    depositAfter: after.depositRequired,
    depositChanged: !toMoney(before.depositRequired).equals(toMoney(after.depositRequired)),
    amountReceived: after.amountReceived,
    depositOutstanding: after.depositOutstanding,
    remainingBalance: after.remainingBalance,
    overpaid: after.overpaid,
    hasOverpaid: toMoney(after.overpaid).greaterThan(0),
    statusFrom: before.paymentStatus,
    statusTo: after.paymentStatus,
    statusChanged: before.paymentStatus !== after.paymentStatus,
  };
}

/**
 * Whether saving will NOT move stock — the order has shipped, been handed over or cancelled, so only its items and
 * totals change and its status, tracking and dates stay as they are.
 */
export function stockWillNotMove(order: Pick<EditableOrder, "stockAdjusts">): boolean {
  return !order.stockAdjusts;
}

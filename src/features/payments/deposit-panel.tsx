"use client";

import { Info } from "lucide-react";
import type { OrderDetail } from "src/api/orders.endpoints";
import { useStoreFormat } from "src/common/format/store-format";
import { PaymentStatusSignal } from "src/features/status/status-signal";
import { confirmGateNote, depositFieldsOf, depositRows, proofAmountsLine, recordedPaymentLabel, remainingBalanceNote } from "./deposit-display";

/**
 * The payment picture of an order placed under the payment policy: the total, what staff have verified, what is
 * still unpaid — and the payment history (receipts and payments staff recorded without one), oldest first. Renders nothing for a legacy order, which has none of it.
 *
 * The remaining balance is information only. The customer is asked to transfer it before shipping; staff are never
 * blocked on it, so it reads as a note, not a warning on a button.
 */
export function DepositPanel({ order }: { order: OrderDetail }) {
  const { money, dateTime } = useStoreFormat();
  const fields = depositFieldsOf(order.payment);
  if (!fields) return null;
  const gate = confirmGateNote(fields, order.total);
  const balance = remainingBalanceNote(fields, money);
  const proofs = order.payment.proofs ?? [];

  return (
    <div className="mb-4 flex flex-col gap-3 border-b border-[var(--st-line)] pb-4">
      <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1.5">
        {depositRows(fields, order.total).map((row) => (
          <div key={row.key} className="contents">
            <dt className={row.emphasis ? "font-semibold text-[var(--st-ink)]" : "text-[var(--st-ink-muted)]"}>{row.label}</dt>
            <dd className={"st-figure text-end " + (row.emphasis ? "font-semibold" : "")}>{money(row.amount)}</dd>
          </div>
        ))}
      </dl>
      {gate ? (
        <p className="flex items-start gap-1.5 text-[13px] text-[var(--st-status-pending)]">
          <Info aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
          {gate}
        </p>
      ) : null}
      {balance ? <p className="text-[13px] text-[var(--st-ink-muted)]">{balance}</p> : null}

      {proofs.length > 0 ? (
        <section aria-label="Payment history">
          <h3 className="mb-2 text-[13px] font-semibold text-[var(--st-ink-muted)]">Payment history</h3>
          <ol className="flex flex-col gap-2">
            {proofs.map((proof) => {
              const amounts = proofAmountsLine(proof, money);
              const recorded = recordedPaymentLabel(proof);
              return (
                <li key={proof.proofId} className="flex flex-col gap-0.5 border border-[var(--st-line)] px-3 py-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <PaymentStatusSignal status={proof.status} />
                    <span className="text-[13px] text-[var(--st-ink-muted)]">{dateTime(proof.submittedAt)}</span>
                  </div>
                  {recorded ? <p className="text-[13px]">{recorded}</p> : null}
                  {amounts ? <p className="st-figure text-[13px]">{amounts}</p> : null}
                  {proof.note ? (
                    <p dir="auto" className="break-words text-[13px]">
                      {proof.note}
                    </p>
                  ) : null}
                  {proof.rejectionReason ? (
                    <p dir="auto" className="text-[13px]">
                      “{proof.rejectionReason}”
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ol>
        </section>
      ) : null}
    </div>
  );
}

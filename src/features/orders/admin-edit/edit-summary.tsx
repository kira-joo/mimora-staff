"use client";

import { AlertTriangle, Info } from "lucide-react";
import type { ReactNode } from "react";
import type { AdminEditQuote, AdminEditableOrder, OrderSnapshot, PaymentPicture, SnapshotLine } from "src/api/order-admin-edit.endpoints";
import { useStoreFormat } from "src/common/format/store-format";
import { ORDER_STATUS, PAYMENT_STATUS } from "src/features/status/status-vocabulary";
import type { PaymentStatus } from "src/api/orders.endpoints";
import { CustomItemBadge } from "../custom-item-badge";
import { diffSnapshots, discountSourceLabel, type LineChange } from "./admin-edit-diff";

/*
 * The review panel: before → after, read off the server's quote. Nothing here is computed from the form — a figure on
 * this panel is a figure the save will write. Presentational, so it renders from a fixture in tests.
 */

const hasValue = (amount: string) => /[1-9]/.test(amount);
const signed = (amount: string, money: (value: string) => string) => (amount.startsWith("-") ? `−${money(amount.slice(1))}` : hasValue(amount) ? `+${money(amount)}` : money(amount));
const paymentStatusLabel = (status: string) => PAYMENT_STATUS[status as PaymentStatus]?.label ?? status;

export interface EditSummaryProps {
  editable: Pick<AdminEditableOrder, "status" | "stockAdjusts" | "current" | "payment" | "policy">;
  /** Absent until staff press "Review changes". */
  quote?: AdminEditQuote;
  /** The form changed after the quote was made: its numbers are no longer what a save would write. */
  outdated?: boolean;
  /** The buttons — rendered at the bottom of the panel so they sit beside the numbers they act on. */
  actions?: ReactNode;
}

export function EditSummary({ editable, quote, outdated, actions }: EditSummaryProps) {
  const { money } = useStoreFormat();
  const before: OrderSnapshot = quote?.before ?? editable.current;
  const after = quote?.after;
  const stockHeld = editable.stockAdjusts;

  return (
    <section aria-labelledby="edit-summary-heading" className="min-w-0 border border-[var(--st-line)] bg-[var(--st-surface)] p-5">
      <h2 id="edit-summary-heading" className="mb-3 text-[13px] font-semibold uppercase tracking-[0.06em] text-[var(--st-ink-muted)]">
        Summary of changes
      </h2>

      {!quote ? (
        <p className="mb-3 flex gap-2 text-[var(--st-ink-muted)]" data-testid="summary-hint">
          <Info aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          <span>Make your changes, then choose Review changes to see the new totals before anything is saved.</span>
        </p>
      ) : outdated ? (
        <p role="status" className="mb-3 flex gap-2 text-[var(--st-status-pending)]" data-testid="summary-outdated">
          <AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          <span>You changed the order after this review. Review changes again before saving.</span>
        </p>
      ) : null}

      <table className="w-full text-start">
        <caption className="sr-only">Order totals before and after the change</caption>
        <thead>
          <tr className="border-b border-[var(--st-line)] text-[13px] text-[var(--st-ink-muted)]">
            <th scope="col" className="py-1.5 pe-2 text-start font-medium">
              <span className="sr-only">Amount</span>
            </th>
            <th scope="col" className="py-1.5 pe-2 text-end font-medium">Now</th>
            <th scope="col" className="py-1.5 text-end font-medium">After</th>
          </tr>
        </thead>
        <tbody>
          <TotalsRow label="Subtotal" before={money(before.subtotal)} after={after ? money(after.subtotal) : undefined} changed={Boolean(after) && before.subtotal !== after?.subtotal} />
          <TotalsRow
            label="Discount"
            note={discountSourceLabel((after ?? before).discountSource)}
            before={hasValue(before.discount) ? `−${money(before.discount)}` : "—"}
            after={after ? (hasValue(after.discount) ? `−${money(after.discount)}` : "—") : undefined}
            changed={Boolean(after) && before.discount !== after?.discount}
          />
          <TotalsRow
            label="Delivery"
            note={(after ?? before).shippingFeeOverridden ? "Set by staff" : undefined}
            before={money(before.shippingFee)}
            after={after ? money(after.shippingFee) : undefined}
            changed={Boolean(after) && before.shippingFee !== after?.shippingFee}
          />
          <TotalsRow
            label="Gift wrap"
            note={(after ?? before).giftWrap ? `${(after ?? before).giftWrap?.quantity} × ${money((after ?? before).giftWrap?.unitFee)}` : undefined}
            before={before.giftWrap ? money(before.giftWrap.fee) : "—"}
            after={after ? (after.giftWrap ? money(after.giftWrap.fee) : "—") : undefined}
            changed={Boolean(after) && (before.giftWrap?.fee ?? "") !== (after?.giftWrap?.fee ?? "")}
          />
          <TotalsRow
            label={`Tax${before.taxMode === "INCLUDED" ? " (included)" : ""}`}
            before={money(before.tax)}
            after={after ? money(after.tax) : undefined}
            changed={Boolean(after) && before.tax !== after?.tax}
          />
          <TotalsRow strong label="Total" before={money(before.total)} after={after ? money(after.total) : undefined} changed={Boolean(after) && before.total !== after?.total} />
        </tbody>
      </table>

      {quote ? (
        <p className="mt-3 flex items-baseline justify-between gap-3 font-semibold" data-testid="total-change">
          <span>Change in total</span>
          <bdi className="st-figure">{signed(quote.totalChange, money)}</bdi>
        </p>
      ) : null}

      {quote ? <ChangeList quote={quote} /> : null}

      {quote?.payment ? <PaymentBlock payment={quote.payment} /> : !quote && editable.payment ? <PaymentBlock payment={{ before: editable.payment, after: editable.payment }} current /> : null}

      <StockBlock quote={quote} status={editable.status} stockAdjusts={stockHeld} />

      {quote && quote.warnings.length > 0 ? (
        <div role="status" className="mt-4 border border-[var(--st-status-pending)] bg-[var(--st-canvas)] p-3" data-testid="warnings">
          <h3 className="mb-1.5 flex items-center gap-2 font-semibold text-[var(--st-status-pending)]">
            <AlertTriangle aria-hidden="true" className="size-4 shrink-0" />
            Please check
          </h3>
          <ul className="list-disc space-y-1 ps-5">
            {quote.warnings.map((warning) => (
              <li key={warning} dir="auto" className="break-words">{warning}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {actions ? <div className="mt-5 flex flex-col gap-2 border-t border-[var(--st-line)] pt-4">{actions}</div> : null}
    </section>
  );
}

function TotalsRow({ label, note, before, after, changed, strong }: { label: string; note?: string; before: string; after?: string; changed?: boolean; strong?: boolean }) {
  return (
    <tr className={`border-b border-[var(--st-line)] last:border-0 ${strong ? "font-semibold" : ""}`}>
      <th scope="row" className="py-1.5 pe-2 text-start font-normal">
        <span className={strong ? "font-semibold" : ""}>{label}</span>
        {note ? <span dir="auto" className="block break-words text-[13px] font-normal text-[var(--st-ink-muted)]">{note}</span> : null}
      </th>
      <td className="st-figure py-1.5 pe-2 text-end align-top text-[var(--st-ink-muted)]">{before}</td>
      <td className={`st-figure py-1.5 text-end align-top ${changed ? "font-semibold" : ""}`}>
        {after ?? <span aria-hidden="true">·</span>}
        {changed ? <span className="sr-only"> (changed)</span> : null}
      </td>
    </tr>
  );
}

function LineName({ line }: { line: Pick<SnapshotLine, "productName" | "variantDescription" | "sku" | "kind"> }) {
  return (
    <>
      <span dir="auto" className="break-words font-medium">{line.productName}</span>
      {line.variantDescription ? <span dir="auto" className="break-words text-[var(--st-ink-muted)]"> · {line.variantDescription}</span> : null}{" "}
      {line.kind === "CUSTOM" ? <CustomItemBadge /> : <bdi className="st-figure text-[13px] text-[var(--st-ink-muted)]">({line.sku})</bdi>}
    </>
  );
}

function ChangeList({ quote }: { quote: AdminEditQuote }) {
  const { money } = useStoreFormat();
  const diff = diffSnapshots(quote.before, quote.after);
  if (diff.lines.length === 0 && diff.fields.length === 0) {
    return <p className="mt-4 text-[var(--st-ink-muted)]" data-testid="no-changes">Nothing differs from the order as it stands.</p>;
  }
  return (
    <div className="mt-4" data-testid="change-list">
      <h3 className="mb-1.5 font-semibold">What changes</h3>
      <ul className="space-y-1.5">
        {diff.lines.map((change, index) => (
          <li key={index} className="min-w-0">
            <LineChangeText change={change} money={money} />
          </li>
        ))}
        {diff.fields.map((field) => (
          <li key={field.label} className="min-w-0">
            <span className="font-medium">{field.label}:</span>{" "}
            <span dir="auto" className="break-words text-[var(--st-ink-muted)]">{field.before}</span>
            <span aria-hidden="true"> → </span>
            <span className="sr-only"> changed to </span>
            <span dir="auto" className="break-words">{field.after}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function LineChangeText({ change, money }: { change: LineChange; money: (value: string) => string }) {
  if (change.type === "added") {
    return (
      <>
        <span className="font-semibold">Added</span> <LineName line={change.line} /> — <bdi className="st-figure">{change.line.quantity} × {money(change.line.unitPrice)}</bdi>
        {change.line.kind === "CUSTOM" && change.line.imageUrl ? <span className="block text-[13px] text-[var(--st-ink-muted)]">With a picture</span> : null}
        {change.line.note ? <span dir="auto" className="block break-words text-[13px] text-[var(--st-ink-muted)]">Note: {change.line.note}</span> : null}
      </>
    );
  }
  if (change.type === "removed") {
    return (
      <>
        <span className="font-semibold">Removed</span> <LineName line={change.line} /> — <bdi className="st-figure">{change.line.quantity} × {money(change.line.unitPrice)}</bdi>
      </>
    );
  }
  const { before, after, fields } = change;
  return (
    <>
      <span className="font-semibold">Changed</span> <LineName line={after} />
      <span className="block text-[13px] text-[var(--st-ink-muted)]">
        {fields.includes("name") ? <span dir="auto">Name: {before.productName} → {after.productName}. </span> : null}
        {fields.includes("description") ? <span dir="auto">Description: {before.variantDescription || "none"} → {after.variantDescription || "none"}. </span> : null}
        {fields.includes("variant") ? <span dir="auto">Variant: {before.variantDescription || before.sku} → {after.variantDescription || after.sku}. </span> : null}
        {fields.includes("quantity") ? <bdi className="st-figure">Quantity: {before.quantity} → {after.quantity}. </bdi> : null}
        {fields.includes("price") ? <bdi className="st-figure">Unit price: {money(before.unitPrice)} → {money(after.unitPrice)}{after.priceOverridden ? " (set by staff)" : ""}. </bdi> : null}
        {fields.includes("note") ? <span dir="auto">Note: {before.note || "none"} → {after.note || "none"}. </span> : null}
        {fields.includes("image") ? <span>Picture: {before.imageUrl ? (after.imageUrl ? "replaced" : "removed") : "added"}.</span> : null}
      </span>
    </>
  );
}

function PaymentBlock({ payment, current }: { payment: { before: PaymentPicture; after: PaymentPicture }; current?: boolean }) {
  const { money } = useStoreFormat();
  const { before, after } = payment;
  const overpaid = hasValue(after.overpaid);
  const statusChanged = before.paymentStatus !== after.paymentStatus;
  return (
    <div className="mt-4 border-t border-[var(--st-line)] pt-4" data-testid="payment-picture">
      <h3 className="mb-1.5 font-semibold">{current ? "Payment today" : "Payment after this change"}</h3>
      <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1">
        <dt>Amount received</dt>
        <dd className="st-figure text-end">{money(after.amountReceived)}</dd>
        {hasValue(after.refundedTotal) ? (
          <>
            <dt>Refunded</dt>
            <dd className="st-figure text-end">{money(after.refundedTotal)}</dd>
          </>
        ) : null}
        <dt>Remaining balance</dt>
        <dd className="st-figure text-end">
          {!current && before.remainingBalance !== after.remainingBalance ? <><span className="text-[var(--st-ink-muted)]">{money(before.remainingBalance)}</span><span aria-hidden="true"> → </span><span className="sr-only"> changes to </span></> : null}
          {money(after.remainingBalance)}
        </dd>
        {overpaid ? (
          <>
            <dt className="font-semibold text-[var(--st-status-pending)]">Overpaid</dt>
            <dd className="st-figure text-end font-semibold text-[var(--st-status-pending)]">{money(after.overpaid)}</dd>
          </>
        ) : null}
        <dt>Payment status</dt>
        <dd className="text-end">
          {statusChanged && !current ? <><span className="text-[var(--st-ink-muted)]">{paymentStatusLabel(before.paymentStatus)}</span><span aria-hidden="true"> → </span><span className="sr-only"> becomes </span></> : null}
          {paymentStatusLabel(after.paymentStatus)}
        </dd>
      </dl>
      <p className="mt-2 text-[13px] text-[var(--st-ink-muted)]">
        Saving never charges or refunds money. Money already received or refunded stays exactly as recorded.
        {overpaid ? " If a refund is due, record it separately." : ""}
      </p>
    </div>
  );
}

function StockBlock({ quote, status, stockAdjusts }: { quote?: AdminEditQuote; status: AdminEditableOrder["status"]; stockAdjusts: boolean }) {
  const statusLabel = ORDER_STATUS[status]?.label ?? status;
  const adjusts = quote ? quote.stock.adjusts : stockAdjusts;
  return (
    <div className="mt-4 border-t border-[var(--st-line)] pt-4" data-testid="stock-effect">
      <h3 className="mb-1.5 font-semibold">Stock</h3>
      {!adjusts ? (
        <p>
          Stock will not be adjusted: the order is <strong>{statusLabel}</strong>. Items and totals change on the order only.
          {quote?.stock.note ? <span dir="auto" className="block break-words text-[var(--st-ink-muted)]">{quote.stock.note}</span> : null}
        </p>
      ) : !quote ? (
        <p className="text-[var(--st-ink-muted)]">Stock is reserved or released for any item or quantity you change. Review to see exactly what moves.</p>
      ) : quote.stock.movements.length === 0 ? (
        <p>No stock movement.</p>
      ) : (
        <ul className="space-y-1">
          {quote.stock.movements.map((movement) => (
            <li key={movement.variantId} className="flex items-baseline justify-between gap-3">
              <bdi className="st-figure break-all">{movement.sku}</bdi>
              <span className="st-figure whitespace-nowrap">
                {movement.delta < 0 ? `−${Math.abs(movement.delta)} reserved` : `+${movement.delta} released`}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

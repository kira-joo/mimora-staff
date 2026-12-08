import { UserPen } from "lucide-react";
import type { OrderDetail, OrderLine } from "src/api/orders.endpoints";

/*
 * The fields the Admin Order Editor can set, as the order record shows them: an item note under its line, a marker on
 * a hand-set price, the gift message, the delivery instructions and a manual discount's reason. Presentational, so
 * the order page and its tests share one rendering. Every content string is `dir="auto"`: it may be Arabic.
 */

/** An item note, shown beneath the item name. Customer-visible, so staff see what the customer sees. */
export function LineNote({ note }: { note?: string }) {
  if (!note) return null;
  return (
    <span dir="auto" data-testid="line-note" className="mt-1 block whitespace-pre-line break-words border-s-2 border-[var(--st-line-strong)] ps-2 text-[13px]">
      <span className="sr-only">Item note: </span>
      {note}
    </span>
  );
}

/** Marks a unit price staff typed in rather than took from the catalogue. Icon and text, never colour alone. */
export function PriceSetByStaff({ line }: { line: Pick<OrderLine, "priceOverridden"> }) {
  if (!line.priceOverridden) return null;
  return (
    <span data-testid="price-by-staff" className="mt-0.5 flex items-center justify-end gap-1 whitespace-nowrap text-[12px] font-sans text-[var(--st-ink-muted)]">
      <UserPen aria-hidden="true" className="size-3" />
      Price set by staff
    </span>
  );
}

/** What the discount row is called: a manual discount says so, with its reason. */
export function DiscountLabel({ manualDiscount }: { manualDiscount?: OrderDetail["manualDiscount"] }) {
  if (!manualDiscount) return <>Discount</>;
  return (
    <>
      Discount <span className="font-normal">(manual{manualDiscount.reason ? <>: <span dir="auto" data-testid="manual-discount-reason">{manualDiscount.reason}</span></> : null})</span>
    </>
  );
}

export function TextBlock({ text, testId }: { text: string; testId?: string }) {
  return (
    <p dir="auto" data-testid={testId} className="whitespace-pre-line break-words">
      {text}
    </p>
  );
}

"use client";

import { ImageOff, Package } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import type { OrderLine } from "src/api/orders.endpoints";
import { AppRoute } from "src/common/routes/app-route";
import { CustomItemBadge } from "./custom-item-badge";

const THUMB = 48;

/** A fixed 48px box, so a missing or failed image never shifts the row. The name sits beside it, hence the empty alt. */
export function LineThumb({ src, custom }: { src?: string; custom?: boolean }) {
  const [failed, setFailed] = useState(false);
  return (
    <span
      data-testid="line-thumb"
      className="flex flex-none items-center justify-center overflow-hidden rounded-md border border-[var(--st-line)] bg-[var(--st-surface)]"
      style={{ width: THUMB, height: THUMB }}
    >
      {src && !failed ? (
        // A custom item's picture may be a link on any host, which has no business learning where it is shown: no referrer.
        // eslint-disable-next-line @next/next/no-img-element -- a small staff thumbnail, like the other staff previews
        <img src={src} alt="" loading="lazy" width={THUMB} height={THUMB} referrerPolicy="no-referrer" onError={() => setFailed(true)} className="size-full object-contain" />
      ) : custom ? (
        // A custom item with no picture (or one that no longer opens): a neutral package glyph, never a catalog lookup.
        <Package aria-hidden="true" data-testid="line-thumb-custom" className="size-5 text-[var(--st-ink-muted)]" />
      ) : (
        <ImageOff aria-hidden="true" className="size-4 text-[var(--st-ink-muted)]" />
      )}
    </span>
  );
}

/**
 * The Item cell of an order line: thumbnail, then the snapshotted name (a link to the staff product page while the
 * product still exists) with its variant description beneath. Only the name is the link, not the row.
 */
export function OrderLineItem({ line }: { line: Pick<OrderLine, "productId" | "imageUrl" | "productName" | "variantDescription" | "kind"> }) {
  return (
    <div className="flex min-w-0 items-center gap-3">
      <LineThumb key={line.imageUrl} src={line.imageUrl} custom={line.kind === "CUSTOM"} />
      <div className="min-w-[6rem] flex-1">
        {line.kind === "CUSTOM" ? (
          <span className="mb-0.5 block">
            <CustomItemBadge />
          </span>
        ) : null}
        {line.productId && line.kind !== "CUSTOM" ? (
          <Link
            href={AppRoute.PRODUCT(line.productId)}
            dir="auto"
            // A one-line name is ~20px tall; an invisible hit area reaches 12px above and 14px below it, so the tap
            // target is >= 44px (measured 46.3px for a one-line name) without growing the row (the 48px thumbnail already sets its height).
            // The cell's 10px top padding plus the centred content's slack absorb it, so it never overlaps the previous row.
            className="relative block break-words font-medium underline-offset-2 before:absolute before:inset-x-0 before:-top-3 before:-bottom-3.5 before:content-[''] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--st-focus)]"
          >
            {line.productName}
          </Link>
        ) : (
          <span dir="auto" className="block break-words font-medium">
            {line.productName}
          </span>
        )}
        {line.variantDescription ? (
          <span dir="auto" className="block break-words text-[13px] text-[var(--st-ink-muted)]">
            {line.variantDescription}
          </span>
        ) : null}
      </div>
    </div>
  );
}

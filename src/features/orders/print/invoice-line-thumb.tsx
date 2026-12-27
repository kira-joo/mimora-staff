"use client";

import { ImageOff, Package, Tag } from "lucide-react";
import { useState } from "react";

/**
 * The product thumbnail beside an invoice line's name. A fixed box (`.line-thumb`, see print.css), so a missing or
 * failed image leaves the row exactly as tall as a loaded one. The image is shown whole (`object-fit: contain`: never
 * cropped, never stretched). It is eager, not lazy — a lazy image below the fold would not exist yet when the sheet
 * is printed. The name sits right beside it, so the image itself carries no alt text.
 */
export function InvoiceLineThumb({ src, custom }: { src?: string; custom?: boolean }) {
  const [failed, setFailed] = useState(false);
  return (
    <span className="line-thumb" data-testid="invoice-line-thumb">
      {src && !failed ? (
        // eslint-disable-next-line @next/next/no-img-element -- a small print thumbnail; next/image's lazy loader and resizer have no place on a printed page
        <img src={src} alt="" width={44} height={44} loading="eager" decoding="async" referrerPolicy="no-referrer" onError={() => setFailed(true)} style={{ objectFit: "contain" }} />
      ) : custom ? (
        <Package aria-hidden="true" data-testid="invoice-line-thumb-placeholder" className="line-thumb-placeholder" />
      ) : (
        <ImageOff aria-hidden="true" data-testid="invoice-line-thumb-placeholder" className="line-thumb-placeholder" />
      )}
    </span>
  );
}

/** A custom item's marker on a printed document: text beside an icon, in plain ink so it survives a black-and-white printer. */
export function PrintCustomBadge() {
  return (
    <span data-testid="print-custom-badge" style={{ display: "inline-flex", alignItems: "center", gap: "3pt", border: "1px solid var(--st-ink)", padding: "0 4pt", fontSize: "8pt", fontWeight: 600, whiteSpace: "nowrap" }}>
      <Tag aria-hidden="true" width={9} height={9} />
      Custom item
    </span>
  );
}

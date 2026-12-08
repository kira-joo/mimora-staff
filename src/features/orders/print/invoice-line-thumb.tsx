"use client";

import { ImageOff } from "lucide-react";
import { useState } from "react";

/**
 * The product thumbnail beside an invoice line's name. A fixed box (`.line-thumb`, see print.css), so a missing or
 * failed image leaves the row exactly as tall as a loaded one. The image is shown whole (`object-fit: contain`: never
 * cropped, never stretched). It is eager, not lazy — a lazy image below the fold would not exist yet when the sheet
 * is printed. The name sits right beside it, so the image itself carries no alt text.
 */
export function InvoiceLineThumb({ src }: { src?: string }) {
  const [failed, setFailed] = useState(false);
  return (
    <span className="line-thumb" data-testid="invoice-line-thumb">
      {src && !failed ? (
        // eslint-disable-next-line @next/next/no-img-element -- a small print thumbnail; next/image's lazy loader and resizer have no place on a printed page
        <img src={src} alt="" width={44} height={44} loading="eager" decoding="async" onError={() => setFailed(true)} style={{ objectFit: "contain" }} />
      ) : (
        <ImageOff aria-hidden="true" data-testid="invoice-line-thumb-placeholder" className="line-thumb-placeholder" />
      )}
    </span>
  );
}

"use client";

import { Copy } from "lucide-react";
import { useState } from "react";
import { CustomButton } from "@kira-joo/frontend-toolkit-tailwind/primitives";

async function fetchGuestLink(orderId: string): Promise<string> {
  const response = await fetch(`/api/admin/orders/${encodeURIComponent(orderId)}/guest-order-link`, { cache: "no-store" });
  if (!response.ok) throw new Error("Could not retrieve the guest order link.");
  const { url } = await response.json();
  if (typeof url !== "string") throw new Error("Missing guest order link.");
  return url;
}

export function CopyGuestOrderLink({ orderId }: { orderId: string }) {
  const [copying, setCopying] = useState(false);
  const [feedback, setFeedback] = useState("");

  async function copy() {
    setFeedback("");
    setCopying(true);
    try {
      const clipboard = navigator.clipboard;
      if (clipboard?.write && typeof ClipboardItem !== "undefined") {
        // Call write during the click, while Safari still has user activation.
        const text = fetchGuestLink(orderId).then((url) => new Blob([url], { type: "text/plain" }));
        void text.catch(() => undefined);
        await clipboard.write([new ClipboardItem({ "text/plain": text })]);
      } else if (clipboard?.writeText) {
        await clipboard.writeText(await fetchGuestLink(orderId));
      } else {
        throw new Error("Clipboard unavailable.");
      }
      setFeedback("Guest order link copied.");
    } catch {
      setFeedback("Could not copy the guest order link. Check clipboard access or try again.");
    } finally {
      setCopying(false);
    }
  }

  return (
    <div>
      <CustomButton variant="outline" onClick={copy} loading={copying}>
        <Copy aria-hidden="true" className="size-4" />
        Copy Guest Order Link
      </CustomButton>
      <p role="status" className="text-[13px] text-[var(--st-ink-muted)]">{feedback}</p>
    </div>
  );
}

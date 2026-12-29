import { DialogProvider } from "@kira-joo/frontend-toolkit-tailwind/dialog";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DIALOG_LABELS } from "src/common/config/dialog-labels.constant";
import { StoreFormatProvider } from "src/common/format/store-format";
import { RecordPaymentDialog } from "./record-payment-button";

type DialogProps = Parameters<typeof RecordPaymentDialog>[0];

const html = renderToStaticMarkup(
  <StoreFormatProvider currency="EGP" timeZone="Africa/Cairo">
    <DialogProvider labels={DIALOG_LABELS}>
      <RecordPaymentDialog {...({ orderNumber: "ORD-000042", total: "450.00", unpaid: "250.00", partial: true, titleId: "t", descriptionId: "d", resolve: () => undefined, dismiss: () => undefined } as unknown as DialogProps)} />
    </DialogProvider>
  </StoreFormatProvider>
);

describe("RecordPaymentDialog", () => {
  it("picks the method with the console's own select, never the browser's native one, and starts with nothing chosen", () => {
    expect(html).toMatch(/<button[^>]*role="combobox"/);
    expect(html).toContain("Choose how it was paid");
    expect(html).not.toMatch(/<option[^>]*>Cash/);
  });

  it("starts at what is still unpaid, with an optional note", () => {
    expect(html).toContain('value="250.00"');
    expect(html).toContain("Note (optional)");
  });
});

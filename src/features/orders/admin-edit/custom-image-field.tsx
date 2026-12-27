"use client";

import { CustomInput } from "@kira-joo/frontend-toolkit-tailwind/inputs";
import { ImageOff, ImagePlus } from "lucide-react";
import { useId, useState } from "react";
import { uploadOrderItemImageEndpoint } from "src/api/media.endpoints";
import { ImageUploadField } from "src/features/media/image-upload-field";
import { orderItemMediaSpec } from "src/server/admin/media/media-targets";
import { normalizeImageUrl } from "src/server/commerce/custom-item-image";
import type { CustomImage } from "./admin-edit-model";

const POLICY = orderItemMediaSpec().policy;

type Source = "link" | "upload";
const SOURCES: ReadonlyArray<{ value: Source; label: string }> = [
  { value: "link", label: "Image link" },
  { value: "upload", label: "Upload image" },
];

/**
 * A custom item's picture, given one of two ways: a direct link, used as it is and not saved to our storage, or an
 * upload. Choosing the other way changes nothing by itself — the item keeps its picture until a link is typed or a file
 * is uploaded — so looking at the second option never loses the first.
 */
export function CustomImageField({ image, onChange, onUploadingChange, error, disabled }: { image: CustomImage; onChange: (next: CustomImage) => void; onUploadingChange?: (uploading: boolean) => void; error?: string; disabled?: boolean }) {
  const name = useId();
  const [source, setSource] = useState<Source>(image.publicId ? "upload" : "link");
  const link = image.publicId ? "" : image.url;
  return (
    <fieldset className="flex min-w-0 flex-col gap-3" data-testid="custom-image-field">
      <legend className="mb-1.5 font-medium">Picture (optional)</legend>
      <div className="flex flex-wrap gap-x-6">
        {SOURCES.map(({ value, label }) => (
          <label key={value} className="flex min-h-11 cursor-pointer items-center gap-2">
            <input type="radio" name={name} value={value} checked={source === value} disabled={disabled} onChange={() => setSource(value)} />
            {label}
          </label>
        ))}
      </div>
      {source === "link" ? (
        <div className="flex min-w-0 items-start gap-4">
          <LinkPreview key={link} url={link} />
          <div className="min-w-0 flex-1">
            <CustomInput
              label="Image link" type="url" inputMode="url" dir="ltr" placeholder="https://" value={link} disabled={disabled} error={error}
              description={image.publicId ? "A link typed here replaces the uploaded image." : "Used directly from its own site, not saved to our storage. If that site removes the picture, it disappears from the order too."}
              onChange={(event) => onChange({ url: event.target.value })}
            />
          </div>
        </div>
      ) : (
        <ImageUploadField
          label="Uploaded image" value={image.publicId ? { secureUrl: image.url } : null} uploadEndpoint={uploadOrderItemImageEndpoint} policy={POLICY} disabled={disabled}
          description={image.url && !image.publicId ? "An upload replaces the link." : undefined}
          onUploadingChange={onUploadingChange}
          onChange={(asset) => onChange(asset ? { url: asset.secureUrl, publicId: asset.publicId } : { url: "" })}
        />
      )}
    </fieldset>
  );
}

/** Shows what the link opens, because only a browser can tell whether it is a picture. Mounted anew per link, so a corrected one is tried again. */
function LinkPreview({ url }: { url: string }) {
  const [failed, setFailed] = useState(false);
  const src = normalizeImageUrl(url);
  return (
    <div className="flex w-24 shrink-0 flex-col gap-1">
      <div className="flex size-24 items-center justify-center overflow-hidden rounded-md border border-[var(--st-line)] bg-[var(--st-canvas)]">
        {src && !failed ? (
          // eslint-disable-next-line @next/next/no-img-element -- a link on any host: shown as it is, never through our optimiser
          <img src={src} alt="Image link preview" referrerPolicy="no-referrer" onError={() => setFailed(true)} className="size-full object-contain" />
        ) : failed ? (
          <ImageOff aria-hidden="true" className="size-6 text-[var(--st-status-danger)]" />
        ) : (
          <ImagePlus aria-hidden="true" className="size-6 text-[var(--st-ink-muted)]" />
        )}
      </div>
      {failed ? <p role="status" className="text-[13px] text-[var(--st-status-danger)]">No picture opens from this link.</p> : null}
    </div>
  );
}

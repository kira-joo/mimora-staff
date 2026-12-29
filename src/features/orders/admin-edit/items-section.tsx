"use client";

import { useRequesterQuery } from "@kira-joo/frontend-toolkit-core";
import { FeatureFilterCombobox } from "@kira-joo/frontend-toolkit-tailwind/combobox";
import { CustomInput, CustomTextarea } from "@kira-joo/frontend-toolkit-tailwind/inputs";
import { CustomButton } from "@kira-joo/frontend-toolkit-tailwind/primitives";
import { CustomSelect } from "@kira-joo/frontend-toolkit-tailwind/select";
import { Minus, Plus, Trash2 } from "lucide-react";
import { useId, useState } from "react";
import { listOrderEditVariants, searchOrderEditProducts, type EditCatalogProduct, type EditCatalogVariant } from "src/api/order-admin-edit.endpoints";
import { useStoreFormat } from "src/common/format/store-format";
import { normalizeImageUrl } from "src/server/commerce/custom-item-image";
import { CustomItemBadge } from "../custom-item-badge";
import { LineThumb } from "../order-line-item";
import { CustomImageField } from "./custom-image-field";
import {
  EMPTY_CUSTOM_ITEM, MAX_CUSTOM_DESCRIPTION, MAX_CUSTOM_NAME, MAX_LINES, MAX_NOTE, MAX_QUANTITY, addCatalogLine, addCustomLine, changeLineVariant, customImageOf, customLineLabel, isVariantChanged, removeLine,
  setCustomDescription, setCustomImage, setCustomName, setLineNote, setLinePrice, setLinePriceOverride, setLineQuantity, stepLineQuantity, validateCustomItem,
  type CatalogVariantChoice, type CustomItemInput, type EditorLine,
} from "./admin-edit-model";
import { CONTENT_SELECT, END_OF_CONTENT, Section, ToggleField, type SectionProps } from "./editor-ui";

type Locale = "ar" | "en";
const localized = (value: { ar: string; en: string }, locale: Locale) => value[locale] || value.en || value.ar;
/** Product names in the catalogue are bilingual; staff search in either, so both are shown. */
const bothNames = (name: { ar: string; en: string }) => [name.en, name.ar].filter(Boolean).join(" · ");

function variantChoice(variant: EditCatalogVariant, locale: Locale): CatalogVariantChoice {
  return { variantId: variant.id, sku: variant.sku, price: variant.price, ...(variant.imageUrl ? { imageUrl: variant.imageUrl } : {}), variantDescription: variant.options.map((option) => localized(option, locale)).join(" / ") };
}

export function ItemsSection({ draft, update, errors, disabled, locale }: SectionProps & { locale: Locale }) {
  const empty = draft.lines.length === 0;
  return (
    <Section id="items" title={`Items (${draft.lines.length})`} description="Change quantities, swap a variant, set a price by hand, or remove an item. Add a catalogue product or a custom item. You can remove everything and rebuild the order — at least one item is needed to save.">
      {errors.lines ? <p role="alert" className="text-[var(--st-status-danger)]">{errors.lines}</p> : null}
      {empty ? <p className="border border-dashed border-[var(--st-line-strong)] p-4 text-[var(--st-ink-muted)]">No items yet. Add a product or a custom item below.</p> : null}
      <ul className="flex flex-col gap-3">
        {draft.lines.map((line, index) => (
          <li key={line.key} className="min-w-0 border border-[var(--st-line)] p-4">
            {line.kind === "CUSTOM"
              ? <CustomLineEditor line={line} index={index} update={update} errors={errors} disabled={disabled} />
              : <LineEditor line={line} index={index} update={update} errors={errors} disabled={disabled} locale={locale} />}
          </li>
        ))}
      </ul>
      <AddProduct disabled={disabled || draft.lines.length >= MAX_LINES} locale={locale} onAdd={(choice) => update((current) => addCatalogLine(current, choice))} />
      <AddCustomItem disabled={disabled || draft.lines.length >= MAX_LINES} onAdd={(input) => update((current) => addCustomLine(current, input))} />
    </Section>
  );
}

function LineEditor({ line, index, update, errors, disabled, locale }: Pick<SectionProps, "update" | "errors" | "disabled"> & { line: EditorLine; index: number; locale: Locale }) {
  const { money } = useStoreFormat();
  const [pickingVariant, setPickingVariant] = useState(false);
  const name = line.productName || line.sku;
  const quantityError = errors[`lines.${index}.quantity`];
  const changed = isVariantChanged(line);
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 items-start gap-3">
        <LineThumb key={line.imageUrl} src={line.imageUrl} />
        <div className="min-w-0 flex-1">
          <p dir="auto" className="break-words font-medium">{name}</p>
          {line.variantDescription ? <p dir="auto" className="break-words text-[13px] text-[var(--st-ink-muted)]">{line.variantDescription}</p> : null}
          <p className="text-[13px] text-[var(--st-ink-muted)]">
            <bdi className="st-figure">{line.sku}</bdi>
            {changed ? <span className="ms-2 font-medium text-[var(--st-status-pending)]">Variant changed</span> : null}
            {!line.lineId ? <span className="ms-2 font-medium text-[var(--st-status-confirmed)]">New item</span> : null}
          </p>
        </div>
        <CustomButton variant="outline" onClick={() => update((current) => removeLine(current, line.key))} disabled={disabled} leftIcon={Trash2} aria-label={`Remove ${name}`} className="min-h-11 shrink-0">
          Remove
        </CustomButton>
      </div>

      <div className="grid min-w-0 gap-4 sm:grid-cols-[auto_minmax(0,1fr)]">
        <QuantityControl line={line} name={name} error={quantityError} disabled={disabled} update={update} />
        <div className="flex min-w-0 flex-col">
          <ToggleField
            label="Set the unit price by hand"
            checked={line.priceOverride}
            disabled={disabled}
            onChange={(on) => update((current) => setLinePriceOverride(current, line.key, on))}
            description={priceDescription(line, money)}
          />
          {line.priceOverride ? (
            <CustomInput
              label="Unit price" inputMode="decimal" dir="ltr" className="st-figure" value={line.unitPrice} disabled={disabled}
              error={errors[`lines.${index}.unitPrice`]}
              onChange={(event) => update((current) => setLinePrice(current, line.key, event.target.value))}
            />
          ) : null}
        </div>
      </div>

      <CustomTextarea
        label="Item note" rows={2} maxLength={MAX_NOTE} dir="auto" value={line.note} disabled={disabled}
        description="Shown to the customer and printed on the packing slip and invoice."
        error={errors[`lines.${index}.note`]}
        onChange={(event) => update((current) => setLineNote(current, line.key, event.target.value))}
      />

      {line.productId ? (
        <div className="flex flex-col gap-2">
          <CustomButton variant="ghost" onClick={() => setPickingVariant((open) => !open)} disabled={disabled} aria-expanded={pickingVariant} className="min-h-11 self-start">
            {pickingVariant ? "Close variant picker" : "Change variant"}
          </CustomButton>
          {pickingVariant ? (
            <VariantPicker
              productId={line.productId} locale={locale} currentVariantId={line.variantId} name={name}
              onPick={(choice) => update((current) => changeLineVariant(current, line.key, { ...choice, productId: line.productId }))}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function QuantityControl({ line, name, error, disabled, update }: { line: EditorLine; name: string; error?: string; disabled?: boolean; update: SectionProps["update"] }) {
  const quantityId = useId();
  const quantityError = error;
  return (
      <div className="flex flex-col gap-1.5">
        <label htmlFor={quantityId} className="font-medium">Quantity</label>
        <div className="flex items-center gap-1" role="group" aria-label={`Quantity for ${name}`}>
          <CustomButton variant="outline" onClick={() => update((current) => stepLineQuantity(current, line.key, -1))} disabled={disabled} aria-label={`Decrease quantity of ${name}`} className="size-11 shrink-0 p-0">
            <Minus aria-hidden="true" className="size-4" />
          </CustomButton>
          <input
            id={quantityId} inputMode="numeric" dir="ltr" value={line.quantity} disabled={disabled}
            aria-invalid={quantityError ? true : undefined} aria-describedby={quantityError ? `${quantityId}-e` : undefined}
            onChange={(event) => update((current) => setLineQuantity(current, line.key, event.target.value.replace(/[^\d]/g, "")))}
            className="st-figure min-h-11 w-16 rounded-md border border-[var(--st-line-strong)] bg-[var(--st-surface)] px-2 text-center focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--st-focus)]"
          />
          <CustomButton variant="outline" onClick={() => update((current) => stepLineQuantity(current, line.key, 1))} disabled={disabled} aria-label={`Increase quantity of ${name}`} className="size-11 shrink-0 p-0">
            <Plus aria-hidden="true" className="size-4" />
          </CustomButton>
        </div>
        {quantityError ? <p id={`${quantityId}-e`} className="text-[13px] text-[var(--st-status-danger)]">{quantityError}</p> : null}
      </div>
  );
}

function priceDescription(line: EditorLine, money: (value: string | undefined) => string): string {
  const parts: string[] = [];
  if (line.orderUnitPrice !== undefined && !isVariantChanged(line)) parts.push(`Order price ${money(line.orderUnitPrice)}`);
  if (line.catalogUnitPrice !== undefined) parts.push(`Catalogue price ${money(line.catalogUnitPrice)}`);
  if (line.wasOverridden) parts.push("Price set by staff");
  return parts.join(" · ");
}

function variantLabel(variant: EditCatalogVariant, locale: Locale, money: (value: string) => string, current: boolean): string {
  const options = variant.options.map((option) => localized(option, locale)).join(" / ");
  return [options ? options + END_OF_CONTENT : variant.sku, variant.sku, money(variant.price), variant.stock > 0 ? `${variant.stock} in stock` : "out of stock", current ? "current" : ""].filter(Boolean).join(" · ");
}

/**
 * A product's variants, fetched when the picker opens. An out-of-stock variant stays selectable — staff may be
 * correcting an order on a status that holds no stock, and the server decides (a 409 on save says if stock is short).
 */
function VariantPicker({ productId, locale, currentVariantId, name, onPick }: { productId: string; locale: Locale; currentVariantId: string; name: string; onPick: (choice: CatalogVariantChoice) => void }) {
  const { money } = useStoreFormat();
  const query = useRequesterQuery({ endpoint: listOrderEditVariants, options: { query: { productId } } });
  if (query.isLoading) return <p role="status" className="text-[var(--st-ink-muted)]">Loading variants…</p>;
  if (query.isError || !query.data) return <p role="alert" className="text-[var(--st-status-danger)]">The variants could not be loaded. Close the picker and try again.</p>;
  const variants = query.data.variants;
  if (variants.length === 0) return <p className="text-[var(--st-ink-muted)]">This product has no other available variants.</p>;
  return (
    <CustomSelect<string>
      {...CONTENT_SELECT} label={`Variant of ${name}`} value={currentVariantId} placeholder="Choose a variant…"
      options={variants.map((variant) => ({ value: variant.id, label: variantLabel(variant, locale, money, variant.id === currentVariantId) }))}
      onChange={(id) => {
        const variant = variants.find((item) => item.id === id);
        if (variant) onPick(variantChoice(variant, locale));
      }}
    />
  );
}

function AddProduct({ disabled, locale, onAdd }: { disabled?: boolean; locale: Locale; onAdd: (choice: CatalogVariantChoice) => void }) {
  const { money } = useStoreFormat();
  const headingId = useId();
  const [product, setProduct] = useState<EditCatalogProduct>();
  const [variantId, setVariantId] = useState("");
  const query = useRequesterQuery({ endpoint: listOrderEditVariants, options: { query: { productId: product?._id ?? "" } }, queryOptions: { enabled: Boolean(product) } });
  const variants = query.data?.variants ?? [];
  const selected = variants.find((variant) => variant.id === variantId);
  return (
    <div role="group" aria-labelledby={headingId} className="flex min-w-0 flex-col gap-3 border-t border-[var(--st-line)] pt-4">
      <h3 id={headingId} className="font-semibold">Add a product</h3>
      <div className="min-w-0">
        <FeatureFilterCombobox<EditCatalogProduct, typeof searchOrderEditProducts>
          endpoint={searchOrderEditProducts} searchQueryKey="search" optionValue="_id" optionLabel={(item) => bothNames(item.name)}
          placeholder="Search products by name…" emptyMessage="No matching products"
          onChange={(_, item) => { setProduct(item); setVariantId(""); }}
        />
      </div>
      {product ? (
        query.isLoading ? <p role="status" className="text-[var(--st-ink-muted)]">Loading variants…</p>
        : query.isError ? <p role="alert" className="text-[var(--st-status-danger)]">The variants could not be loaded.</p>
        : (
          <CustomSelect<string>
            {...CONTENT_SELECT} label={`Variant of ${localized(product.name, locale)}`} value={variantId} placeholder="Choose a variant…" disabled={disabled}
            options={variants.map((variant) => ({ value: variant.id, label: variantLabel(variant, locale, money, false) }))}
            onChange={(id) => setVariantId(String(id))}
          />
        )
      ) : null}
      <CustomButton
        variant="outline" disabled={disabled || !selected || !product} className="min-h-11 self-start" leftIcon={Plus}
        onClick={() => {
          if (!selected || !product) return;
          onAdd({ ...variantChoice(selected, locale), productId: product._id, productName: localized(product.name, locale) });
          setVariantId("");
        }}
      >
        Add to order
      </CustomButton>
    </div>
  );
}

/**
 * A custom item: not a catalogue product, so no SKU, no variant and no catalogue price — just what staff
 * typed, with a picture if they gave it one. It is badged (icon and text) so it is never mistaken for a product, and it never moves stock.
 */
function CustomLineEditor({ line, index, update, errors, disabled }: Pick<SectionProps, "update" | "errors" | "disabled"> & { line: EditorLine; index: number }) {
  const name = customLineLabel(line) || "custom item";
  const err = (field: string) => errors[`lines.${index}.${field}`];
  return (
    <div className="flex min-w-0 flex-col gap-4" data-testid="custom-line-editor">
      <div className="flex min-w-0 items-start gap-3">
        <LineThumb key={line.imageUrl} src={normalizeImageUrl(line.imageUrl ?? "")} custom />
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-2">
            <CustomItemBadge />
            {!line.lineId ? <span className="font-medium text-[var(--st-status-confirmed)]">New item</span> : null}
          </p>
          <p dir="auto" className="mt-1 break-words font-medium">{customLineLabel(line) || "Unnamed custom item"}</p>
        </div>
        <CustomButton variant="outline" onClick={() => update((current) => removeLine(current, line.key))} disabled={disabled} leftIcon={Trash2} aria-label={`Remove ${name}`} className="min-h-11 shrink-0">
          Remove
        </CustomButton>
      </div>

      <div className="grid min-w-0 gap-4 sm:grid-cols-2">
        <CustomInput
          label="Name (English)" dir="ltr" maxLength={MAX_CUSTOM_NAME} value={line.nameEn} disabled={disabled} error={err("name")}
          onChange={(event) => update((current) => setCustomName(current, line.key, "en", event.target.value))}
        />
        <CustomInput
          label="Name (Arabic)" dir="rtl" maxLength={MAX_CUSTOM_NAME} value={line.nameAr} disabled={disabled}
          onChange={(event) => update((current) => setCustomName(current, line.key, "ar", event.target.value))}
        />
      </div>

      <div className="grid min-w-0 gap-4 sm:grid-cols-[auto_minmax(0,1fr)]">
        <QuantityControl line={line} name={name} error={err("quantity")} disabled={disabled} update={update} />
        <CustomInput
          label="Unit price" inputMode="decimal" dir="ltr" className="st-figure" value={line.unitPrice} disabled={disabled} error={err("unitPrice")}
          description={line.orderUnitPrice !== undefined ? "Set by staff · not tied to the catalogue" : "Set by staff"}
          onChange={(event) => update((current) => setLinePrice(current, line.key, event.target.value))}
        />
      </div>

      <CustomImageField image={customImageOf(line)} disabled={disabled} error={err("image")} onChange={(image) => update((current) => setCustomImage(current, line.key, image))} />

      <CustomTextarea
        label="Description" rows={2} maxLength={MAX_CUSTOM_DESCRIPTION} dir="auto" value={line.variantDescription} disabled={disabled} error={err("description")}
        description="Optional. Shown under the item name on the order, invoice and packing slip."
        onChange={(event) => update((current) => setCustomDescription(current, line.key, event.target.value))}
      />
      <CustomTextarea
        label="Item note" rows={2} maxLength={MAX_NOTE} dir="auto" value={line.note} disabled={disabled} error={err("note")}
        description="Shown to the customer and printed on the packing slip and invoice."
        onChange={(event) => update((current) => setLineNote(current, line.key, event.target.value))}
      />
    </div>
  );
}

/** Staff-typed item that is not in the catalogue. Validated here with the same rules the server applies; the server stays the authority. */
function AddCustomItem({ disabled, onAdd }: { disabled?: boolean; onAdd: (input: CustomItemInput) => void }) {
  const headingId = useId();
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState<CustomItemInput>(EMPTY_CUSTOM_ITEM);
  const [showErrors, setShowErrors] = useState(false);
  const [uploading, setUploading] = useState(false);
  const errors = showErrors ? validateCustomItem(input) : {};
  const set = (field: Exclude<keyof CustomItemInput, "image">) => (value: string) => setInput((current) => ({ ...current, [field]: value }));
  const submit = () => {
    if (Object.keys(validateCustomItem(input)).length > 0) {
      setShowErrors(true);
      return;
    }
    onAdd(input);
    setInput(EMPTY_CUSTOM_ITEM);
    setShowErrors(false);
    setOpen(false);
  };
  return (
    <div role="group" aria-labelledby={headingId} className="flex min-w-0 flex-col gap-3 border-t border-[var(--st-line)] pt-4">
      <h3 id={headingId} className="font-semibold">Add a custom item</h3>
      {!open ? (
        <>
          <p className="text-[var(--st-ink-muted)]">For something that is not in the catalogue, such as a gift card or a service. It has no SKU and never changes stock.</p>
          <CustomButton variant="outline" onClick={() => setOpen(true)} disabled={disabled} aria-expanded={false} leftIcon={Plus} className="min-h-11 self-start">
            Add custom item
          </CustomButton>
        </>
      ) : (
        <div className="flex min-w-0 flex-col gap-4" data-testid="custom-item-form">
          <div className="grid min-w-0 gap-4 sm:grid-cols-2">
            <CustomInput label="Name (English)" dir="ltr" maxLength={MAX_CUSTOM_NAME} value={input.nameEn} error={errors.name} onChange={(event) => set("nameEn")(event.target.value)} />
            <CustomInput label="Name (Arabic)" dir="rtl" maxLength={MAX_CUSTOM_NAME} value={input.nameAr} description="Enter at least one name." onChange={(event) => set("nameAr")(event.target.value)} />
          </div>
          <div className="grid min-w-0 gap-4 sm:grid-cols-2">
            <CustomInput label="Unit price" inputMode="decimal" dir="ltr" className="st-figure" value={input.unitPrice} error={errors.unitPrice} description="For example 100.00" onChange={(event) => set("unitPrice")(event.target.value)} />
            <CustomInput
              label="Quantity" inputMode="numeric" dir="ltr" className="st-figure" value={input.quantity} error={errors.quantity} description={`1 to ${MAX_QUANTITY}`}
              onChange={(event) => set("quantity")(event.target.value.replace(/[^\d]/g, ""))}
            />
          </div>
          <CustomImageField image={input.image} disabled={disabled} error={errors.image} onUploadingChange={setUploading} onChange={(image) => setInput((current) => ({ ...current, image }))} />
          <CustomTextarea label="Description (optional)" rows={2} maxLength={MAX_CUSTOM_DESCRIPTION} dir="auto" value={input.description} error={errors.description} onChange={(event) => set("description")(event.target.value)} />
          <CustomTextarea label="Note (optional)" rows={2} maxLength={MAX_NOTE} dir="auto" value={input.note} error={errors.note} onChange={(event) => set("note")(event.target.value)} />
          <div className="flex flex-wrap gap-2">
            <CustomButton variant="outline" onClick={submit} disabled={disabled || uploading} leftIcon={Plus} className="min-h-11">{uploading ? "Uploading image…" : "Add to order"}</CustomButton>
            <CustomButton variant="ghost" onClick={() => { setOpen(false); setShowErrors(false); }} className="min-h-11">Cancel</CustomButton>
          </div>
        </div>
      )}
    </div>
  );
}

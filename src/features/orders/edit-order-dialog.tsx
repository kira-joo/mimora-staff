"use client";

import { requester, useRequesterQuery } from "@kira-joo/frontend-toolkit-core";
import { FeatureFilterCombobox } from "@kira-joo/frontend-toolkit-tailwind/combobox";
import { DialogBody, useDialog, type DialogContentProps } from "@kira-joo/frontend-toolkit-tailwind/dialog";
import { CustomButton, showApiErrorToast, toast } from "@kira-joo/frontend-toolkit-tailwind/primitives";
import { useState } from "react";
import {
  getEditableOrderEndpoint, listOrderEditVariants, previewOrderEditEndpoint, saveOrderEditEndpoint, searchOrderEditProducts,
  type EditCatalogProduct, type EditableOrder, type OrderEditDraftDto, type OrderEditQuote, type SavedOrderEdit,
} from "src/api/order-edit.endpoints";
import type { OrderDetail } from "src/api/orders.endpoints";
import { CustomPermission } from "src/common/authorization/authorization-registry";
import { useStoreFormat } from "src/common/format/store-format";
import { usePermission } from "src/features/auth/use-permission";
import { editDepositView, stockWillNotMove } from "./edit-order-deposit";
import { orderEditLabels } from "./edit-order-labels";

const INPUT = "min-h-11 w-full rounded border border-[var(--st-line-strong)] bg-[var(--st-surface)] px-3 py-2";
const summaryFields = ["subtotal", "discount", "shippingFee", "giftWrapFee", "tax", "total", "totalChange"] as const;
const addressFields = ["recipientName", "phone", "addressLine1", "addressLine2", "city", "governorate", "postalCode"] as const;
type Locale = "ar" | "en";
type Labels = (typeof orderEditLabels)["en"];
type Row = EditableOrder["lines"][number];
type Props = DialogContentProps<boolean> & { orderId: string; orderNumber: string };

export function EditOrderAction({ order, onChanged }: { order: OrderDetail; onChanged: () => void }) {
  const can = usePermission();
  const { openDialog } = useDialog();
  if (!can(CustomPermission.ORDER_EDIT)) return null;
  return (
    <div className="flex flex-col items-start gap-1">
      <CustomButton variant="outline" onClick={async () => {
        const dialog = openDialog<typeof EditOrderDialog, boolean>({ component: EditOrderDialog, props: { orderId: order._id, orderNumber: order.orderNumber } });
        const result = await dialog.result;
        if (result.status === "resolved" && result.value) onChanged();
      }}>
        Edit Order
      </CustomButton>
    </div>
  );
}

function EditOrderDialog(props: Props) {
  const query = useRequesterQuery({ endpoint: getEditableOrderEndpoint, options: { params: { id: props.orderId } } });
  if (query.data) return <EditOrderForm key={query.data.revision} {...props} initial={query.data} />;
  return <DialogBody titleId={props.titleId} descriptionId={props.descriptionId} title="Edit Order">
    <p role="status">{query.isError ? orderEditLabels.en.loadError : orderEditLabels.en.loading}</p>
  </DialogBody>;
}

function EditOrderForm({ orderId, orderNumber, initial, titleId, descriptionId, resolve, dismiss }: Props & { initial: EditableOrder }) {
  const [locale, setLocale] = useState<Locale>(initial.locale);
  const [rows, setRows] = useState<Row[]>(initial.lines);
  const [notes, setNotes] = useState(initial.notes);
  const [address, setAddress] = useState(initial.address);
  const [zoneId, setZoneId] = useState(initial.zoneId ?? "");
  const [quote, setQuote] = useState<{ draft: OrderEditDraftDto; value: OrderEditQuote; key: string }>();
  const [busy, setBusy] = useState(false);
  const { money } = useStoreFormat();
  const t = orderEditLabels[locale];
  const shape = (items: Row[]) => items.map(({ variantId, quantity }) => ({ variantId, quantity }));
  const linesChanged = JSON.stringify(shape(rows)) !== JSON.stringify(shape(initial.lines));
  const addressChanged = JSON.stringify(address) !== JSON.stringify(initial.address) || zoneId !== (initial.zoneId ?? "");
  const dirty = linesChanged || addressChanged || notes !== initial.notes;
  const valid = rows.length > 0 && rows.length <= 100 && rows.every((line) => Number.isInteger(line.quantity) && line.quantity >= 1 && line.quantity <= 999);

  function revise(change: () => void) {
    setQuote(undefined);
    change();
  }

  async function review() {
    const draft: OrderEditDraftDto = {
      revision: initial.revision, ...(linesChanged ? { lines: shape(rows) } : {}),
      ...(addressChanged && address ? { address: { ...address, ...(zoneId ? { zoneId } : {}) } } : {}),
      ...(notes !== initial.notes ? { notes } : {}),
    };
    setBusy(true);
    try {
      const value = await requester(previewOrderEditEndpoint, { params: { id: orderId }, body: draft });
      setQuote({ value, draft, key: crypto.randomUUID() });
    } catch (error) { showApiErrorToast(error); }
    finally { setBusy(false); }
  }

  async function save() {
    if (!quote) return;
    setBusy(true);
    try {
      const saved: SavedOrderEdit = await requester(saveOrderEditEndpoint, { params: { id: orderId }, body: { ...quote.draft, quoteDigest: quote.value.digest }, headers: { "Idempotency-Key": quote.key } });
      // Shipped, handed-over and cancelled orders change items and totals only — say so rather than imply stock moved.
      toast.success(stockWillNotMove(initial) && saved.stockAdjusted === false ? t.stockNotAdjustedSaved : locale === "ar" ? "تم تحديث الطلب" : "Order updated");
      resolve(true);
    } catch (error) { showApiErrorToast(error); }
    finally { setBusy(false); }
  }

  return (
    <DialogBody titleId={titleId} descriptionId={descriptionId} title={`${t.heading} ${orderNumber}`} description={t.explanation}
      actions={<><CustomButton variant="outline" onClick={dismiss} disabled={busy}>{t.cancel}</CustomButton>
        <CustomButton onClick={review} disabled={busy || !dirty || !valid} loading={busy && !quote}>{t.preview}</CustomButton>
        <CustomButton onClick={save} disabled={busy || !quote} loading={busy && Boolean(quote)}>{t.save}</CustomButton></>}>
      <div dir={locale === "ar" ? "rtl" : "ltr"} lang={locale} className="min-w-0 space-y-4">
        <CustomButton variant="ghost" onClick={() => setLocale(locale === "ar" ? "en" : "ar")}>{t.language}</CustomButton>
        {stockWillNotMove(initial) ? <p role="note" className="rounded border border-[var(--st-line-strong)] bg-[var(--st-canvas)] p-3 text-sm">{t.stockNotAdjusted}</p> : null}
        <fieldset disabled={busy} className="min-w-0 space-y-3">
          <legend className="font-semibold">{t.items}</legend>
          <ul className="space-y-2">
            {rows.map((row) => (
              <li key={row.variantId} className="flex flex-wrap items-end gap-3 rounded border border-[var(--st-line)] p-3">
                <div className="min-w-0 flex-1 basis-32"><p dir="auto" className="font-medium">{row.productName}</p><p dir="auto" className="text-sm">{row.variantDescription} · <bdi>{row.sku}</bdi></p></div>
                <label className="w-24 text-sm">{t.quantity}<input className={INPUT} type="number" min={1} max={999} value={row.quantity || ""} onChange={(event) => revise(() => setRows(rows.map((line) => line.variantId === row.variantId ? { ...line, quantity: Number(event.target.value) } : line)))} /></label>
                <CustomButton variant="outline" onClick={() => revise(() => setRows(rows.filter((line) => line.variantId !== row.variantId)))} aria-label={`${t.remove} ${row.sku}`}>{t.remove}</CustomButton>
              </li>
            ))}
          </ul>
          <EditItemPicker locale={locale} t={t} onAdd={(item) => revise(() => {
            setRows((current) => current.some((row) => row.variantId === item.variantId)
              ? current.map((row) => row.variantId === item.variantId ? { ...row, quantity: row.quantity + 1 } : row)
              : [...current, item]);
          })} />
        </fieldset>
        <label className="block text-sm">{t.notes}
          <textarea className={INPUT} rows={3} maxLength={500} disabled={busy} value={notes} onChange={(event) => revise(() => setNotes(event.target.value))} />
        </label>
        {address ? (
          <fieldset disabled={busy} className="grid min-w-0 gap-3 sm:grid-cols-2">
            <legend className="mb-2 font-semibold">{t.delivery}</legend>
            {initial.byZone ? (
              <label className="text-sm">{t.zone}
                <select className={INPUT} value={zoneId} onChange={(event) => revise(() => setZoneId(event.target.value))}>
                  <option value="">{t.choose}</option>
                  {initial.zones.map((item) => <option key={item.id} value={item.id}>{item.name[locale] || item.name.en}</option>)}
                </select>
              </label>
            ) : null}
            {addressFields.filter((field) => !initial.byZone || field !== "governorate").map((field) => (
              <label className="text-sm" key={field}>{t[field]}
                <input className={INPUT} type={field === "phone" ? "tel" : "text"} value={address[field] ?? ""} onChange={(event) => revise(() => setAddress({ ...address, [field]: event.target.value }))} />
              </label>
            ))}
          </fieldset>
        ) : null}
        {quote ? <QuoteSummary quote={quote.value} t={t} money={money} /> : null}
      </div>
    </DialogBody>
  );
}

function EditItemPicker({ locale, t, onAdd }: { locale: Locale; t: Labels; onAdd: (row: Row) => void }) {
  const [product, setProduct] = useState<EditCatalogProduct>();
  const [variantId, setVariantId] = useState("");
  const query = useRequesterQuery({ endpoint: listOrderEditVariants, options: { query: { productId: product?._id ?? "" } }, queryOptions: { enabled: Boolean(product) } });
  const candidates = query.data?.variants ?? [];
  const selected = candidates.find((variant) => variant.id === variantId && variant.stock > 0);
  const { money } = useStoreFormat();
  return (
    <div className="grid min-w-0 gap-3 sm:grid-cols-2">
      <FeatureFilterCombobox<EditCatalogProduct, typeof searchOrderEditProducts>
        endpoint={searchOrderEditProducts} searchQueryKey="search" optionValue="_id"
        optionLabel={(item) => item.name[locale] || item.name.en} placeholder={t.search} emptyMessage={t.empty}
        onChange={(_, item) => { setProduct(item); setVariantId(""); }}
      />
      {product ? (
        <label className="text-sm">{t.variant}
          <select className={INPUT} value={variantId} onChange={(event) => setVariantId(event.target.value)}>
            <option value="">{t.choose}</option>
            {candidates.map((variant) => (
              <option key={variant.id} value={variant.id} disabled={variant.stock <= 0}>
                {[variant.sku, ...variant.options.map((option) => option[locale] || option.en), money(variant.price), variant.stock > 0 ? `${t.stock}: ${variant.stock}` : t.noStock].join(" · ")}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <CustomButton variant="outline" disabled={!selected || !product} onClick={() => {
        if (!selected || !product) return;
        onAdd({ variantId: selected.id, sku: selected.sku, productName: product.name[locale] || product.name.en, variantDescription: selected.options.map((value) => value[locale] || value.en).join(" / "), quantity: 1, unitPrice: selected.price, lineTotal: selected.price });
      }}>{t.add}</CustomButton>
    </div>
  );
}

function QuoteSummary({ quote, t, money }: { quote: OrderEditQuote; t: Labels; money: ReturnType<typeof useStoreFormat>["money"] }) {
  const variants = new Map([...quote.before.lines, ...quote.lines].map((line) => [line.variantId, line]));
  const before = new Map(quote.before.lines.map((line) => [line.variantId, line]));
  const after = new Map(quote.lines.map((line) => [line.variantId, line]));
  const deposit = editDepositView(quote.deposit);
  return (
    <section aria-live="polite" className="space-y-3 rounded border border-[var(--st-line)] p-3">
      <h3 className="font-semibold">{t.changes}</h3>
      <ul className="space-y-1 text-sm">
        {[...variants].map(([id, line]) => {
          const old = before.get(id);
          const next = after.get(id);
          if (old?.quantity === next?.quantity && old?.unitPrice === next?.unitPrice) return null;
          return <li key={id}><span dir="auto">{line.productName}</span> <bdi>({line.sku})</bdi> · {t.old} {old?.quantity ?? 0} × {money(old?.unitPrice)} · {t.next} {next?.quantity ?? 0} × {money(next?.unitPrice)}</li>;
        })}
        {JSON.stringify(quote.before.address) !== JSON.stringify(quote.address) ? <li>{t.changedAddress}</li> : null}
        {quote.before.notes !== quote.notes ? <li>{t.changedNotes}</li> : null}
      </ul>
      <dl className="grid grid-cols-2 gap-2 text-sm">
        {summaryFields.map((key) => (
          <div key={key} className="contents"><dt>{t[key]}</dt><dd className="text-end"><bdi>{money(quote[key])}</bdi></dd></div>
        ))}
      </dl>
      {deposit ? (
        <div className="space-y-2 border-t border-[var(--st-line)] pt-3">
          <h4 className="font-semibold">{t.paymentHeading}</h4>
          <dl className="grid grid-cols-2 gap-2 text-sm">
            <dt>{t.depositRequired}</dt>
            <dd className="text-end">{deposit.depositChanged ? <>{t.old} <bdi>{money(deposit.depositBefore)}</bdi> · {t.next} <bdi>{money(deposit.depositAfter)}</bdi></> : <bdi>{money(deposit.depositAfter)}</bdi>}</dd>
            <dt>{t.amountReceived}</dt>
            <dd className="text-end"><bdi>{money(deposit.amountReceived)}</bdi></dd>
            <dt>{t.depositOutstanding}</dt>
            <dd className="text-end"><bdi>{money(deposit.depositOutstanding)}</bdi></dd>
            <dt>{t.remainingBalance}</dt>
            <dd className="text-end"><bdi>{money(deposit.remainingBalance)}</bdi></dd>
            {deposit.hasOverpaid ? <><dt className="font-semibold">{t.overpaid}</dt><dd className="text-end font-semibold"><bdi>{money(deposit.overpaid)}</bdi></dd></> : null}
            <dt>{t.paymentStatus}</dt>
            <dd className="text-end">{t.paymentStatusNames[deposit.statusTo] ?? deposit.statusTo}</dd>
          </dl>
          <p className="text-sm text-[var(--st-ink-muted)]">{t.amountReceivedKept}.</p>
          {deposit.statusChanged ? <p className="text-sm font-medium">{t.statusWillBecome} {t.paymentStatusNames[deposit.statusTo] ?? deposit.statusTo}.</p> : null}
          {deposit.hasOverpaid ? <p className="text-sm">{t.overpaidNote}</p> : null}
        </div>
      ) : null}
    </section>
  );
}

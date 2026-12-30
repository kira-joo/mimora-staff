"use client";

import { CustomInput, CustomRadioGroup, CustomTextarea } from "@kira-joo/frontend-toolkit-tailwind/inputs";
import { CustomSelect } from "@kira-joo/frontend-toolkit-tailwind/select";
import type { AdminEditableOrder } from "src/api/order-admin-edit.endpoints";
import { useStoreFormat } from "src/common/format/store-format";
import {
  MAX_CUSTOM_ZONE, MAX_DELIVERY_INSTRUCTIONS, MAX_DISCOUNT_REASON, MAX_GIFT_MESSAGE, MAX_ORDER_NOTES, MAX_REASON, setCustomZone, setDiscountKind, setGiftWrapEnabled, setMode, setZone, usesCustomZone,
  type DiscountKind, type EditorAddress,
} from "./admin-edit-model";
import { CONTENT_SELECT, END_OF_CONTENT, Section, ToggleField, type SectionProps } from "./editor-ui";

type Options = AdminEditableOrder["options"];

const ADDRESS_LABELS: Array<{ field: keyof EditorAddress; label: string; type?: "tel"; required?: boolean; ltr?: boolean }> = [
  { field: "recipientName", label: "Recipient name", required: true },
  { field: "phone", label: "Recipient phone", type: "tel", required: true, ltr: true },
  { field: "addressLine1", label: "Address line 1", required: true },
  { field: "addressLine2", label: "Address line 2" },
  { field: "city", label: "City", required: true },
  { field: "governorate", label: "Governorate", required: true },
  { field: "postalCode", label: "Postal code", ltr: true },
];

/* ------------------------------------------------------------------------------------- gift wrap */

export function GiftWrapSection({ draft, update, errors, disabled, options, hadGiftWrap }: SectionProps & { options: Options; hadGiftWrap: boolean }) {
  const { money } = useStoreFormat();
  const wrap = draft.giftWrap;
  // A store that stopped offering gift wrap can still keep it on an order that already has it, but cannot newly add it.
  const unavailable = !options.giftWrap.available && !hadGiftWrap;
  return (
    <Section id="gift-wrap" title="Gift wrap">
      {unavailable ? <p className="text-[var(--st-ink-muted)]">This store is not offering gift wrap right now, so it cannot be added to this order.</p> : null}
      <ToggleField
        label="Gift box and wrapping" checked={wrap.enabled} disabled={disabled || unavailable}
        description={options.giftWrap.unitFee !== undefined ? `Store fee ${money(options.giftWrap.unitFee)} per box` : undefined}
        onChange={(on) => update((current) => setGiftWrapEnabled(current, on))}
      />
      {wrap.enabled ? (
        <div className="grid min-w-0 gap-4 sm:grid-cols-2">
          <CustomInput
            label="Boxes" inputMode="numeric" dir="ltr" className="st-figure" value={wrap.quantity} disabled={disabled} error={errors["giftWrap.quantity"]}
            onChange={(event) => update((current) => ({ ...current, giftWrap: { ...current.giftWrap, quantity: event.target.value.replace(/[^\d]/g, "") } }))}
          />
          <div className="flex min-w-0 flex-col">
            <ToggleField
              label="Set the fee per box by hand" checked={wrap.overrideFee} disabled={disabled}
              onChange={(on) => update((current) => ({ ...current, giftWrap: { ...current.giftWrap, overrideFee: on } }))}
            />
            {wrap.overrideFee ? (
              <CustomInput
                label="Fee per box" inputMode="decimal" dir="ltr" className="st-figure" value={wrap.unitFee} disabled={disabled} error={errors["giftWrap.unitFee"]}
                onChange={(event) => update((current) => ({ ...current, giftWrap: { ...current.giftWrap, unitFee: event.target.value } }))}
              />
            ) : null}
          </div>
        </div>
      ) : null}
    </Section>
  );
}

/* ------------------------------------------------------------------------------------- contact */

export function ContactSection({ draft, update, errors, disabled }: SectionProps) {
  const set = (field: "name" | "phone" | "email", value: string) => update((current) => ({ ...current, contact: { ...current.contact, [field]: value } }));
  return (
    <Section id="contact" title="Customer and contact" description="The contact details printed on this order's documents. They do not change the customer's account.">
      <div className="grid min-w-0 gap-4 sm:grid-cols-2">
        <CustomInput label="Name" dir="auto" value={draft.contact.name} disabled={disabled} error={errors["contact.name"]} onChange={(event) => set("name", event.target.value)} />
        <CustomInput label="Phone" type="tel" dir="ltr" className="st-figure" value={draft.contact.phone} disabled={disabled} error={errors["contact.phone"]} onChange={(event) => set("phone", event.target.value)} />
        <CustomInput label="Email" type="email" dir="ltr" wrapperClassName="sm:col-span-2" value={draft.contact.email} disabled={disabled} error={errors["contact.email"]} onChange={(event) => set("email", event.target.value)} />
      </div>
    </Section>
  );
}

/* ----------------------------------------------------------------------------------- fulfilment */

/** The zone select's own entry for a delivery that is not one of the store's zones (a zone's value is its database id). */
const CUSTOM_ZONE = "custom";

export function FulfilmentSection({ draft, update, errors, disabled, options, modeChangeAllowed }: SectionProps & { options: Options; modeChangeAllowed: boolean }) {
  const canSwitch = modeChangeAllowed && options.modes.length > 1;
  const delivery = draft.mode === "DELIVERY";
  const custom = usesCustomZone(draft, options);
  const setAddress = (field: keyof EditorAddress, value: string) => update((current) => ({ ...current, address: { ...current.address, [field]: value } }));
  return (
    <Section id="fulfilment" title="Fulfilment">
      {canSwitch ? (
        <CustomRadioGroup<"DELIVERY" | "PICKUP">
          label="How the customer receives the order" orientation="horizontal" value={draft.mode} disabled={disabled}
          options={options.modes.map((mode) => ({ value: mode, label: mode === "DELIVERY" ? "Delivery" : "Pickup" }))}
          onChange={(mode) => update((current) => setMode(current, mode))}
        />
      ) : (
        <p>
          <span className="font-medium">{delivery ? "Delivery" : "Pickup"}</span>
          <span className="block text-[13px] text-[var(--st-ink-muted)]">
            {options.modes.length > 1 ? "The mode cannot change once the order is in this status." : "This store offers only one way to receive an order."}
          </span>
        </p>
      )}

      {delivery ? (
        <>
          {options.byZone ? (
            <CustomSelect<string>
              {...CONTENT_SELECT} label="Delivery zone" required value={custom ? CUSTOM_ZONE : draft.zoneId} placeholder="Choose a zone…" disabled={disabled} error={errors.zoneId}
              options={[{ value: CUSTOM_ZONE, label: "Custom (type a name and fee)" }, ...options.zones.map((zone) => ({ value: zone.id, label: zone.name }))]}
              onChange={(id) => update((current) => (id === CUSTOM_ZONE ? setCustomZone(current) : setZone(current, String(id), options.zones.find((zone) => zone.id === id)?.name)))}
            />
          ) : null}
          {custom ? (
            <div className="grid min-w-0 gap-4 sm:grid-cols-2">
              <CustomInput
                label="Custom delivery name" required dir="auto" maxLength={MAX_CUSTOM_ZONE} value={draft.customZone.name} disabled={disabled} error={errors.customZone}
                description="For this order only: Uber, or a governorate that is not in the list."
                onChange={(event) => update((current) => setCustomZone(current, { name: event.target.value }))}
              />
              <CustomInput
                label="Delivery fee" required inputMode="decimal" dir="ltr" className="st-figure" value={draft.customZone.fee} disabled={disabled} error={errors.shippingFee}
                description="Enter 0.00 for free delivery."
                onChange={(event) => update((current) => setCustomZone(current, { fee: event.target.value }))}
              />
            </div>
          ) : null}
          <fieldset disabled={disabled} className="min-w-0">
            <legend className="mb-3 font-medium">Delivery address</legend>
            <div className="grid min-w-0 gap-4 sm:grid-cols-2">
              {ADDRESS_LABELS.filter((item) => !(options.byZone && !custom && item.field === "governorate")).map((item) => (
                <CustomInput
                  key={item.field} label={item.label} type={item.type} required={item.required} value={draft.address[item.field]}
                  dir={item.ltr ? "ltr" : "auto"} className={item.ltr ? "st-figure" : undefined} error={errors[`address.${item.field}`]}
                  wrapperClassName={item.field === "addressLine1" || item.field === "addressLine2" ? "sm:col-span-2" : undefined}
                  description={custom && item.field === "governorate" ? "Printed on the invoice. Change it if the order goes to another governorate." : undefined}
                  onChange={(event) => setAddress(item.field, event.target.value)}
                />
              ))}
            </div>
          </fieldset>
          {custom ? null : (
            <div className="flex min-w-0 flex-col">
              <ToggleField
                label="Set the delivery fee by hand" checked={draft.shippingFeeOverride} disabled={disabled}
                description={draft.shippingFeeOverride ? "Enter 0.00 for free delivery." : "The fee follows the store's delivery rules for the address and zone."}
                onChange={(on) => update((current) => ({ ...current, shippingFeeOverride: on }))}
              />
              {draft.shippingFeeOverride ? (
                <CustomInput
                  label="Delivery fee" inputMode="decimal" dir="ltr" className="st-figure" value={draft.shippingFee} disabled={disabled} error={errors.shippingFee}
                  onChange={(event) => update((current) => ({ ...current, shippingFee: event.target.value }))}
                />
              ) : null}
            </div>
          )}
          <CustomTextarea
            label="Delivery instructions" rows={2} maxLength={MAX_DELIVERY_INSTRUCTIONS} dir="auto" value={draft.deliveryInstructions} disabled={disabled}
            description="For the courier: landmarks, gate codes, best time. Printed on the packing slip." error={errors.deliveryInstructions}
            onChange={(event) => update((current) => ({ ...current, deliveryInstructions: event.target.value }))}
          />
        </>
      ) : options.pickupLocations.length > 0 ? (
        <CustomSelect<string>
          {...CONTENT_SELECT} label="Pickup location" required value={draft.pickupLocationId} placeholder="Choose a location…" disabled={disabled} error={errors.pickupLocationId}
          options={options.pickupLocations.map((location) => ({ value: location.id, label: `${location.name}${END_OF_CONTENT} — ${location.address}` }))}
          onChange={(id) => update((current) => ({ ...current, pickupLocationId: String(id) }))}
        />
      ) : (
        <p className="text-[var(--st-ink-muted)]">No pickup locations are set up.</p>
      )}
    </Section>
  );
}

/* ------------------------------------------------------------------------------------- discount */

const DISCOUNT_LABEL: Record<DiscountKind, string> = {
  KEEP: "Keep the current discount",
  NONE: "No discount",
  PROMOTION: "Apply a promotion code",
  MANUAL: "Manual discount amount",
};

export function DiscountSection({ draft, update, errors, disabled, currentDiscount }: SectionProps & { currentDiscount?: string }) {
  const discount = draft.discount;
  const set = (change: Partial<typeof discount>) => update((current) => ({ ...current, discount: { ...current.discount, ...change } }));
  return (
    <Section id="discount" title="Discount" description={currentDiscount}>
      <CustomRadioGroup<DiscountKind>
        label="Discount on this order" orientation="vertical" value={discount.kind} disabled={disabled}
        options={(Object.keys(DISCOUNT_LABEL) as DiscountKind[]).map((kind) => ({ value: kind, label: DISCOUNT_LABEL[kind] }))}
        onChange={(kind) => update((current) => setDiscountKind(current, kind))}
      />
      {discount.kind === "PROMOTION" ? (
        <CustomInput label="Promotion code" dir="ltr" className="st-figure" required value={discount.code} disabled={disabled} error={errors["discount.code"]} description="Checked against the promotion's own conditions when you review." onChange={(event) => set({ code: event.target.value })} />
      ) : null}
      {discount.kind === "MANUAL" ? (
        <div className="grid min-w-0 gap-4 sm:grid-cols-2">
          <CustomInput label="Discount amount" required inputMode="decimal" dir="ltr" className="st-figure" value={discount.amount} disabled={disabled} error={errors["discount.amount"]} onChange={(event) => set({ amount: event.target.value })} />
          <CustomInput label="Reason" dir="auto" maxLength={MAX_DISCOUNT_REASON} value={discount.reason} disabled={disabled} error={errors["discount.reason"]} description="Shown on the order and its timeline." onChange={(event) => set({ reason: event.target.value })} />
        </div>
      ) : null}
    </Section>
  );
}

/* ------------------------------------------------------------------------------------- messages */

export function MessagesSection({ draft, update, errors, disabled }: SectionProps) {
  return (
    <Section id="messages" title="Gift message and notes">
      <CustomTextarea
        label="Gift message" rows={3} maxLength={MAX_GIFT_MESSAGE} dir="auto" value={draft.giftMessage} disabled={disabled} error={errors.giftMessage}
        description="Written on the card. Shown to the customer and on the packing slip."
        onChange={(event) => update((current) => ({ ...current, giftMessage: event.target.value }))}
      />
      <CustomTextarea
        label="Order notes" rows={3} maxLength={MAX_ORDER_NOTES} dir="auto" value={draft.notes} disabled={disabled} error={errors.notes}
        description="The order's note: the customer's own words from checkout, if any. Shown on the packing slip."
        onChange={(event) => update((current) => ({ ...current, notes: event.target.value }))}
      />
    </Section>
  );
}

export function ReasonSection({ draft, update, errors, disabled }: SectionProps) {
  return (
    <Section id="reason" title="Reason for change">
      <CustomTextarea
        label="Reason (optional)" rows={2} maxLength={MAX_REASON} dir="auto" value={draft.reason} disabled={disabled} error={errors.reason}
        description="Recorded on the order's timeline with your name."
        onChange={(event) => update((current) => ({ ...current, reason: event.target.value }))}
      />
    </Section>
  );
}

import type {
  AdminEditableOrder, AdminOrderDraft, DraftAddress, DraftDiscount, DraftLine, EditFulfilmentMode, EditorOptions, OrderSnapshot, SnapshotLine,
} from "src/api/order-admin-edit.endpoints";
import { normalizeImageUrl } from "src/server/commerce/custom-item-image";

/*
 * The editor's working copy of an order, and every rule about turning it into the wire draft.
 *
 * Pure on purpose: nothing here renders, fetches or reads the clock, so each rule (a variant change, a price override,
 * a discount kind, gift wrap) is unit-tested without a browser. The form holds text — a half-typed quantity or price
 * is a string, not a number — and `toRequestDraft` is the one place text becomes the contract's types.
 *
 * Money is only ever a decimal STRING here. It is validated by shape and sent as typed; the server does the arithmetic.
 */

export const MAX_LINES = 100;
export const MAX_QUANTITY = 999;
export const MAX_NOTE = 500;
export const MAX_DELIVERY_INSTRUCTIONS = 500;
export const MAX_GIFT_MESSAGE = 1000;
export const MAX_ORDER_NOTES = 500;
export const MAX_REASON = 500;
export const MAX_DISCOUNT_REASON = 200;
export const MAX_CUSTOM_NAME = 200;
export const MAX_CUSTOM_ZONE = 100;
export const MAX_CUSTOM_DESCRIPTION = 500;

export interface EditorLine {
  /** Stable React key — the line's id when it has one, else generated. */
  key: string;
  /** A catalogue line, or a staff-typed custom item (no variant, SKU or catalogue price; it never moves stock). */
  kind: "CATALOG" | "CUSTOM";
  /** A custom item's own name, per language — either may be empty, not both. `productName` stays empty for a custom line. */
  nameEn: string;
  nameAr: string;
  /** Present for a line that already exists on the order. */
  lineId?: string;
  variantId: string;
  /** The variant the line carries on the order today; an existing line whose `variantId` differs is a variant change. */
  originalVariantId?: string;
  productId?: string;
  productName: string;
  variantDescription: string;
  sku: string;
  /** A catalogue line: its image. A custom item: its picture — a link (text, possibly half-typed) or, with `imagePublicId`, an upload. */
  imageUrl?: string;
  imagePublicId?: string;
  /** The custom item already has a picture on the order, so sending none has to say it was removed. */
  hadImage?: boolean;
  /** Text, so a half-typed or empty quantity is representable. */
  quantity: string;
  /** What the order charges today for this exact line (an existing line only). */
  orderUnitPrice?: string;
  /** The catalogue price of the variant the line now points at. */
  catalogUnitPrice?: string;
  /** The line was already priced by hand before this edit. */
  wasOverridden: boolean;
  /** Staff set the price by hand: `unitPrice` is sent. Off: the server prices the line. */
  priceOverride: boolean;
  unitPrice: string;
  note: string;
}

/** A custom item's picture as the form holds it: `url` alone is a link (possibly half-typed, "" for none), with `publicId` it is an upload. */
export interface CustomImage {
  url: string;
  publicId?: string;
}

/** What the "Add custom item" form holds: text, validated by `validateCustomItem`, turned into a line by `addCustomLine`. */
export interface CustomItemInput {
  nameEn: string;
  nameAr: string;
  unitPrice: string;
  quantity: string;
  description: string;
  note: string;
  image: CustomImage;
}

export interface EditorAddress {
  recipientName: string;
  phone: string;
  addressLine1: string;
  addressLine2: string;
  city: string;
  governorate: string;
  postalCode: string;
}

export type DiscountKind = DraftDiscount["kind"];

export interface EditorDraft {
  lines: EditorLine[];
  contact: { name: string; phone: string; email: string };
  mode: EditFulfilmentMode;
  address: EditorAddress;
  zoneId: string;
  /** A delivery outside the store's zones: a name and fee staff type for this order. While on, it stands in for `zoneId` and the fee override, which keep their values for a change of mind. */
  customZone: { enabled: boolean; name: string; fee: string };
  pickupLocationId: string;
  shippingFeeOverride: boolean;
  shippingFee: string;
  deliveryInstructions: string;
  giftWrap: { enabled: boolean; quantity: string; overrideFee: boolean; unitFee: string };
  discount: { kind: DiscountKind; code: string; amount: string; reason: string };
  giftMessage: string;
  notes: string;
  /** Sent with the save, never part of the previewed draft. */
  reason: string;
}

/** A variant picked from the edit catalogue, as the picker shows it. */
export interface CatalogVariantChoice {
  variantId: string;
  sku: string;
  variantDescription: string;
  price: string;
  productId?: string;
  productName?: string;
  imageUrl?: string;
}

const EMPTY_ADDRESS: EditorAddress = { recipientName: "", phone: "", addressLine1: "", addressLine2: "", city: "", governorate: "", postalCode: "" };

let generated = 0;
const generateKey = () => `new-${(generated += 1)}`;

function snapshotLineFor(current: OrderSnapshot, lineId: string | undefined, index: number): SnapshotLine | undefined {
  return (lineId ? current.lines.find((line) => line.lineId === lineId) : undefined) ?? current.lines[index];
}

function addressToEditor(address: DraftAddress | undefined): EditorAddress {
  return {
    recipientName: address?.recipientName ?? "", phone: address?.phone ?? "", addressLine1: address?.addressLine1 ?? "", addressLine2: address?.addressLine2 ?? "",
    city: address?.city ?? "", governorate: address?.governorate ?? "", postalCode: address?.postalCode ?? "",
  };
}

/** The order as it stands, as the form's starting point. Display fields come from the `current` snapshot; sendable fields from the server's own `draft`. */
export function editorDraftFromEditable(editable: AdminEditableOrder): EditorDraft {
  const { draft, current } = editable;
  const lines: EditorLine[] = draft.lines.map((line, index) => {
    const snap = snapshotLineFor(current, line.lineId, index);
    if (line.kind === "CUSTOM") {
      return {
        key: line.lineId ?? generateKey(), kind: "CUSTOM", lineId: line.lineId, variantId: "", nameEn: line.name.en ?? "", nameAr: line.name.ar ?? "",
        productName: snap?.productName ?? "", variantDescription: line.description ?? snap?.variantDescription ?? "", sku: "", quantity: String(line.quantity),
        orderUnitPrice: snap?.unitPrice, wasOverridden: true, priceOverride: true, unitPrice: line.unitPrice, note: line.note ?? snap?.note ?? "",
        ...(line.image ? { imageUrl: line.image.url, imagePublicId: line.image.publicId, hadImage: true } : {}),
      } satisfies EditorLine;
    }
    // A line already priced by hand stays an override, whether or not the server's draft spells its price out: omitting it
    // here would otherwise read as "hand the price back to the catalogue" on an untouched order.
    const overridden = line.unitPrice !== undefined || snap?.priceOverridden === true;
    return {
      key: line.lineId ?? generateKey(),
      kind: "CATALOG" as const,
      nameEn: "",
      nameAr: "",
      lineId: line.lineId,
      variantId: line.variantId,
      originalVariantId: line.lineId ? line.variantId : undefined,
      productId: snap?.productId,
      productName: snap?.productName ?? "",
      variantDescription: snap?.variantDescription ?? "",
      sku: snap?.sku ?? "",
      imageUrl: snap?.imageUrl,
      quantity: String(line.quantity),
      orderUnitPrice: snap?.unitPrice,
      catalogUnitPrice: snap?.catalogUnitPrice,
      wasOverridden: snap?.priceOverridden ?? overridden,
      priceOverride: overridden,
      unitPrice: line.unitPrice ?? snap?.unitPrice ?? "",
      note: line.note ?? snap?.note ?? "",
    };
  });
  const fulfilment = draft.fulfilment;
  const wrap = draft.giftWrap;
  const wrapOn = Boolean(wrap && wrap.quantity > 0);
  const customZone = editable.options.byZone ? fulfilment.customZone : undefined;
  // A custom delivery's fee belongs to it, so it does not follow staff to a saved zone as an override.
  const feeOverride = customZone === undefined && typeof fulfilment.shippingFeeOverride === "string" ? fulfilment.shippingFeeOverride : undefined;
  return {
    lines,
    contact: { name: draft.contact.name ?? "", phone: draft.contact.phone ?? "", email: draft.contact.email ?? "" },
    mode: fulfilment.mode,
    address: addressToEditor(fulfilment.address),
    zoneId: fulfilment.zoneId ?? current.fulfilment.zoneId ?? "",
    customZone: { enabled: customZone !== undefined, name: customZone ?? "", fee: customZone === undefined ? "" : fulfilment.shippingFeeOverride ?? current.shippingFee },
    pickupLocationId: fulfilment.pickupLocationId ?? current.fulfilment.pickupLocation?.id ?? "",
    shippingFeeOverride: feeOverride !== undefined,
    shippingFee: feeOverride ?? current.shippingFee,
    deliveryInstructions: fulfilment.deliveryInstructions ?? "",
    giftWrap: {
      enabled: wrapOn,
      quantity: wrapOn && wrap ? String(wrap.quantity) : "1",
      overrideFee: wrapOn && wrap?.unitFeeOverride !== undefined,
      unitFee: wrap?.unitFeeOverride ?? current.giftWrap?.unitFee ?? editable.options.giftWrap.unitFee ?? "",
    },
    discount: { kind: draft.discount?.kind ?? "KEEP", code: "", amount: "", reason: "" },
    giftMessage: draft.giftMessage ?? "",
    notes: draft.notes ?? "",
    reason: "",
  };
}

/* ------------------------------------------------------------------------------------------ lines */

const updateLine = (draft: EditorDraft, key: string, change: (line: EditorLine) => EditorLine): EditorDraft => ({
  ...draft,
  lines: draft.lines.map((line) => (line.key === key ? change(line) : line)),
});

export function removeLine(draft: EditorDraft, key: string): EditorDraft {
  return { ...draft, lines: draft.lines.filter((line) => line.key !== key) };
}

export function setLineQuantity(draft: EditorDraft, key: string, quantity: string): EditorDraft {
  return updateLine(draft, key, (line) => ({ ...line, quantity }));
}

/** The stepper: always a whole number between 1 and the maximum, whatever the text currently says. */
export function stepLineQuantity(draft: EditorDraft, key: string, delta: 1 | -1): EditorDraft {
  return updateLine(draft, key, (line) => {
    const current = Number.parseInt(line.quantity, 10);
    const base = Number.isInteger(current) && current >= 1 ? Math.min(current, MAX_QUANTITY) : 1;
    return { ...line, quantity: String(Math.min(MAX_QUANTITY, Math.max(1, base + delta))) };
  });
}

export function setLineNote(draft: EditorDraft, key: string, note: string): EditorDraft {
  return updateLine(draft, key, (line) => ({ ...line, note }));
}

export function setLinePrice(draft: EditorDraft, key: string, unitPrice: string): EditorDraft {
  return updateLine(draft, key, (line) => ({ ...line, unitPrice }));
}

/**
 * Turning the override on starts from the price the line carries now (or its catalogue price), so staff edit a number
 * rather than type one from nothing. Turning it off hands the price back to the server: an unchanged variant keeps
 * the order's price, a changed one takes today's catalogue price.
 */
export function setLinePriceOverride(draft: EditorDraft, key: string, on: boolean): EditorDraft {
  return updateLine(draft, key, (line) => {
    if (!on) return { ...line, priceOverride: false };
    const sameVariant = line.originalVariantId === line.variantId;
    const start = line.unitPrice || (sameVariant ? line.orderUnitPrice : undefined) || line.catalogUnitPrice || "";
    return { ...line, priceOverride: true, unitPrice: start };
  });
}

/**
 * Point a line at another variant of the same product. The old variant's price no longer applies: the override is
 * dropped (unless the line's own price was set by hand and staff leave it on), and the display fields follow the new
 * variant. Going back to the original variant restores the order's own price.
 */
export function changeLineVariant(draft: EditorDraft, key: string, choice: CatalogVariantChoice): EditorDraft {
  return updateLine(draft, key, (line) => {
    const backToOriginal = line.originalVariantId === choice.variantId;
    return {
      ...line,
      variantId: choice.variantId,
      sku: choice.sku,
      variantDescription: choice.variantDescription,
      catalogUnitPrice: choice.price,
      imageUrl: backToOriginal ? line.imageUrl : choice.imageUrl,
      priceOverride: backToOriginal ? line.wasOverridden : false,
      unitPrice: backToOriginal ? line.orderUnitPrice ?? "" : choice.price,
    };
  });
}

/** Add a catalogue variant. A variant already on the order gains one unit instead of becoming a second line. */
export function addCatalogLine(draft: EditorDraft, choice: CatalogVariantChoice): EditorDraft {
  const existing = draft.lines.find((line) => line.variantId === choice.variantId);
  if (existing) {
    const current = Number.parseInt(existing.quantity, 10);
    const next = Number.isInteger(current) && current >= 1 ? current + 1 : 1;
    return setLineQuantity(draft, existing.key, String(Math.min(MAX_QUANTITY, next)));
  }
  const line: EditorLine = {
    key: generateKey(),
    kind: "CATALOG",
    nameEn: "",
    nameAr: "",
    variantId: choice.variantId,
    productId: choice.productId,
    productName: choice.productName ?? "",
    variantDescription: choice.variantDescription,
    sku: choice.sku,
    imageUrl: choice.imageUrl,
    quantity: "1",
    catalogUnitPrice: choice.price,
    wasOverridden: false,
    priceOverride: false,
    unitPrice: choice.price,
    note: "",
  };
  return { ...draft, lines: [...draft.lines, line] };
}

/** A line staff changed the variant of, or one that does not exist on the order yet. A custom item has no variant. */
export const isVariantChanged = (line: EditorLine): boolean => line.kind === "CATALOG" && line.lineId !== undefined && line.originalVariantId !== line.variantId;

export const isCustomLine = (line: Pick<EditorLine, "kind">): boolean => line.kind === "CUSTOM";

/** The name staff see for a custom item: English first, then Arabic; both when both exist (staff search and read either). */
export const customLineLabel = (line: Pick<EditorLine, "nameEn" | "nameAr">): string => [line.nameEn.trim(), line.nameAr.trim()].filter(Boolean).join(" · ");

/* ---------------------------------------------------------------------------------- custom items */

export const EMPTY_CUSTOM_ITEM: CustomItemInput = { nameEn: "", nameAr: "", unitPrice: "", quantity: "1", description: "", note: "", image: { url: "" } };

/** Add a custom item. Several custom items are never merged: two lines with the same name stay two lines. */
export function addCustomLine(draft: EditorDraft, input: CustomItemInput): EditorDraft {
  const line: EditorLine = {
    key: generateKey(),
    kind: "CUSTOM",
    nameEn: input.nameEn.trim(),
    nameAr: input.nameAr.trim(),
    variantId: "",
    productName: "",
    variantDescription: input.description.trim(),
    sku: "",
    quantity: input.quantity.trim(),
    wasOverridden: true,
    priceOverride: true,
    unitPrice: input.unitPrice.trim(),
    note: input.note.trim(),
    ...(input.image.url.trim() ? { imageUrl: input.image.url.trim(), imagePublicId: input.image.publicId } : {}),
  };
  return { ...draft, lines: [...draft.lines, line] };
}

export function setCustomName(draft: EditorDraft, key: string, language: "en" | "ar", value: string): EditorDraft {
  return updateLine(draft, key, (line) => (language === "en" ? { ...line, nameEn: value } : { ...line, nameAr: value }));
}

export function setCustomDescription(draft: EditorDraft, key: string, description: string): EditorDraft {
  return updateLine(draft, key, (line) => ({ ...line, variantDescription: description }));
}

export const customImageOf = (line: Pick<EditorLine, "imageUrl" | "imagePublicId">): CustomImage => ({ url: line.imageUrl ?? "", ...(line.imagePublicId ? { publicId: line.imagePublicId } : {}) });

export function setCustomImage(draft: EditorDraft, key: string, image: CustomImage): EditorDraft {
  return updateLine(draft, key, (line) => ({ ...line, imageUrl: image.url === "" ? undefined : image.url, imagePublicId: image.publicId }));
}

const customFieldErrors = (item: { nameEn: string; nameAr: string; unitPrice: string; quantity: string; description: string; note: string; image: CustomImage }, prefix: string): FieldErrors => {
  const errors: FieldErrors = {};
  const en = item.nameEn.trim();
  const ar = item.nameAr.trim();
  if (!en && !ar) errors[`${prefix}name`] = "Enter a name in English, Arabic, or both.";
  else if (en.length > MAX_CUSTOM_NAME || ar.length > MAX_CUSTOM_NAME) errors[`${prefix}name`] = `At most ${MAX_CUSTOM_NAME} characters per name.`;
  if (!isMoneyString(item.unitPrice)) errors[`${prefix}unitPrice`] = "Enter an amount such as 100.00.";
  const quantity = Number(item.quantity);
  if (item.quantity.trim() === "" || !Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY) errors[`${prefix}quantity`] = `Enter a whole number from 1 to ${MAX_QUANTITY}.`;
  if (item.description.length > MAX_CUSTOM_DESCRIPTION) errors[`${prefix}description`] = `At most ${MAX_CUSTOM_DESCRIPTION} characters.`;
  if (item.note.length > MAX_NOTE) errors[`${prefix}note`] = `At most ${MAX_NOTE} characters.`;
  if (item.image.url.trim() !== "" && !normalizeImageUrl(item.image.url)) errors[`${prefix}image`] = "Enter the full link to the picture, starting with https://";
  return errors;
};

/** Field errors for the add form: keys are `name`, `unitPrice`, `quantity`, `description`, `note`, `image`. Empty means it can be added. */
export const validateCustomItem = (input: CustomItemInput): FieldErrors => customFieldErrors(input, "");

/* ------------------------------------------------------------------------------ discount & gift wrap */

export function setDiscountKind(draft: EditorDraft, kind: DiscountKind): EditorDraft {
  return { ...draft, discount: { ...draft.discount, kind } };
}

export function setGiftWrapEnabled(draft: EditorDraft, enabled: boolean): EditorDraft {
  const quantity = enabled && (Number.parseInt(draft.giftWrap.quantity, 10) || 0) < 1 ? "1" : draft.giftWrap.quantity;
  return { ...draft, giftWrap: { ...draft.giftWrap, enabled, quantity } };
}

/* ---------------------------------------------------------------------------------------- the wire */

const text = (value: string) => value.trim();
const optional = (value: string) => (text(value) === "" ? undefined : text(value));

/** One decimal string the server can read: digits with at most two decimals. Never a float. */
export function isMoneyString(value: string): boolean {
  return /^\d{1,9}(\.\d{1,2})?$/.test(value.trim());
}

const isPositiveMoney = (value: string) => isMoneyString(value) && /[1-9]/.test(value);

function quantityOf(line: EditorLine): number {
  const n = Number(line.quantity);
  return Number.isInteger(n) ? n : Number.NaN;
}

/** Sent when there is a picture; `null` only when the order had one and staff took it away. */
function customImageToRequest(line: EditorLine): { image?: { url: string; publicId?: string } | null } {
  const url = text(line.imageUrl ?? "");
  if (url === "") return line.hadImage ? { image: null } : {};
  return { image: { url: normalizeImageUrl(url) ?? url, ...(line.imagePublicId ? { publicId: line.imagePublicId } : {}) } };
}

function lineToRequest(line: EditorLine): DraftLine {
  if (line.kind === "CUSTOM") {
    const en = optional(line.nameEn);
    const ar = optional(line.nameAr);
    return {
      kind: "CUSTOM",
      ...(line.lineId ? { lineId: line.lineId } : {}),
      name: { ...(en ? { en } : {}), ...(ar ? { ar } : {}) },
      unitPrice: text(line.unitPrice),
      quantity: quantityOf(line),
      description: text(line.variantDescription),
      note: text(line.note),
      ...customImageToRequest(line),
    };
  }
  const unitPrice = line.priceOverride
    ? text(line.unitPrice)
    : line.wasOverridden && line.catalogUnitPrice !== undefined && !isVariantChanged(line)
      ? // Handing a hand-set price back to the catalogue: say the catalogue price explicitly, since "omitted" would keep the override.
        line.catalogUnitPrice
      : undefined;
  return {
    ...(line.lineId ? { lineId: line.lineId } : {}),
    variantId: line.variantId,
    quantity: quantityOf(line),
    ...(unitPrice !== undefined ? { unitPrice } : {}),
    note: text(line.note),
  };
}

function discountToRequest(discount: EditorDraft["discount"]): DraftDiscount {
  switch (discount.kind) {
    case "PROMOTION": return { kind: "PROMOTION", code: text(discount.code) };
    case "MANUAL": return { kind: "MANUAL", amount: text(discount.amount), ...(optional(discount.reason) ? { reason: optional(discount.reason) } : {}) };
    default: return { kind: discount.kind };
  }
}

/** Only a store that prices by zone has a zone to replace; elsewhere the governorate and the fee are typed directly. */
export const usesCustomZone = (draft: Pick<EditorDraft, "customZone">, options: Pick<EditorOptions, "byZone">): boolean => options.byZone && draft.customZone.enabled;

export function toRequestDraft(draft: EditorDraft, options: Pick<EditorOptions, "byZone">): AdminOrderDraft {
  const delivery = draft.mode === "DELIVERY";
  const address: DraftAddress = {
    recipientName: text(draft.address.recipientName), phone: text(draft.address.phone), addressLine1: text(draft.address.addressLine1),
    ...(optional(draft.address.addressLine2) ? { addressLine2: optional(draft.address.addressLine2) } : {}),
    city: text(draft.address.city), governorate: text(draft.address.governorate),
    ...(optional(draft.address.postalCode) ? { postalCode: optional(draft.address.postalCode) } : {}),
  };
  const wrapQuantity = Number(draft.giftWrap.quantity);
  const custom = usesCustomZone(draft, options);
  return {
    lines: draft.lines.map(lineToRequest),
    contact: { name: text(draft.contact.name), phone: text(draft.contact.phone), email: text(draft.contact.email) },
    fulfilment: delivery
      ? {
          mode: "DELIVERY",
          address,
          ...(custom ? { customZone: text(draft.customZone.name) } : options.byZone && draft.zoneId ? { zoneId: draft.zoneId } : {}),
          shippingFeeOverride: custom ? text(draft.customZone.fee) : draft.shippingFeeOverride ? text(draft.shippingFee) : null,
          deliveryInstructions: text(draft.deliveryInstructions),
        }
      : { mode: "PICKUP", ...(draft.pickupLocationId ? { pickupLocationId: draft.pickupLocationId } : {}) },
    giftWrap: draft.giftWrap.enabled
      ? { quantity: wrapQuantity, ...(draft.giftWrap.overrideFee ? { unitFeeOverride: text(draft.giftWrap.unitFee) } : {}) }
      : null,
    discount: discountToRequest(draft.discount),
    giftMessage: text(draft.giftMessage),
    notes: text(draft.notes),
  };
}

/** The reason is optional; an empty one is simply not sent. */
export const reasonOf = (draft: EditorDraft): string | undefined => optional(draft.reason);

/** Whether the working copy differs from where it started — what the Review button and the leave-page guard care about. */
export function isDirty(initial: EditorDraft, draft: EditorDraft, options: Pick<EditorOptions, "byZone">): boolean {
  return JSON.stringify(toRequestDraft(initial, options)) !== JSON.stringify(toRequestDraft(draft, options)) || text(draft.reason) !== text(initial.reason);
}

/* ------------------------------------------------------------------------------------- validation */

/** Field errors keyed by a stable path: `lines.0.quantity`, `address.city`, `discount.amount`, `contact.email`, … */
export type FieldErrors = Record<string, string>;

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function validateDraft(draft: EditorDraft, options: Pick<EditorOptions, "byZone" | "pickupLocations">): FieldErrors {
  const errors: FieldErrors = {};
  if (draft.lines.length === 0) errors.lines = "An order needs at least one item.";
  if (draft.lines.length > MAX_LINES) errors.lines = `An order can have at most ${MAX_LINES} items.`;
  draft.lines.forEach((line, index) => {
    if (line.kind === "CUSTOM") {
      Object.assign(errors, customFieldErrors({ ...line, description: line.variantDescription, image: customImageOf(line) }, `lines.${index}.`));
      return;
    }
    const quantity = quantityOf(line);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY) errors[`lines.${index}.quantity`] = `Enter a whole number from 1 to ${MAX_QUANTITY}.`;
    if (line.priceOverride && !isMoneyString(line.unitPrice)) errors[`lines.${index}.unitPrice`] = "Enter an amount such as 120.00.";
    if (line.note.length > MAX_NOTE) errors[`lines.${index}.note`] = `At most ${MAX_NOTE} characters.`;
  });

  if (text(draft.contact.email) && !EMAIL.test(text(draft.contact.email))) errors["contact.email"] = "Enter a valid email address.";

  if (draft.mode === "DELIVERY") {
    const a = draft.address;
    if (!text(a.recipientName)) errors["address.recipientName"] = "Enter the recipient's name.";
    if (!text(a.phone)) errors["address.phone"] = "Enter a phone number for the courier.";
    if (!text(a.addressLine1)) errors["address.addressLine1"] = "Enter the street address.";
    if (!text(a.city)) errors["address.city"] = "Enter the city.";
    const custom = usesCustomZone(draft, options);
    if (options.byZone && !custom) {
      if (!draft.zoneId) errors.zoneId = "Choose a delivery zone.";
    } else if (!text(a.governorate)) errors["address.governorate"] = "Enter the governorate.";
    if (custom) {
      const name = text(draft.customZone.name);
      if (!name) errors.customZone = "Enter a name, such as Uber or the governorate.";
      else if (name.length > MAX_CUSTOM_ZONE) errors.customZone = `At most ${MAX_CUSTOM_ZONE} characters.`;
    }
    if (custom ? !isMoneyString(draft.customZone.fee) : draft.shippingFeeOverride && !isMoneyString(draft.shippingFee)) errors.shippingFee = "Enter an amount such as 50.00 (0.00 for free delivery).";
    if (draft.deliveryInstructions.length > MAX_DELIVERY_INSTRUCTIONS) errors.deliveryInstructions = `At most ${MAX_DELIVERY_INSTRUCTIONS} characters.`;
  } else if (options.pickupLocations.length > 0 && !draft.pickupLocationId) {
    errors.pickupLocationId = "Choose a pickup location.";
  }

  if (draft.giftWrap.enabled) {
    const quantity = Number(draft.giftWrap.quantity);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY) errors["giftWrap.quantity"] = `Enter a whole number from 1 to ${MAX_QUANTITY}.`;
    if (draft.giftWrap.overrideFee && !isMoneyString(draft.giftWrap.unitFee)) errors["giftWrap.unitFee"] = "Enter an amount such as 25.00.";
  }

  if (draft.discount.kind === "PROMOTION" && !text(draft.discount.code)) errors["discount.code"] = "Enter the promotion code.";
  if (draft.discount.kind === "MANUAL") {
    if (!isPositiveMoney(draft.discount.amount)) errors["discount.amount"] = "Enter an amount greater than zero, such as 100.00.";
    if (draft.discount.reason.length > MAX_DISCOUNT_REASON) errors["discount.reason"] = `At most ${MAX_DISCOUNT_REASON} characters.`;
  }

  if (draft.giftMessage.length > MAX_GIFT_MESSAGE) errors.giftMessage = `At most ${MAX_GIFT_MESSAGE} characters.`;
  if (draft.notes.length > MAX_ORDER_NOTES) errors.notes = `At most ${MAX_ORDER_NOTES} characters.`;
  if (draft.reason.length > MAX_REASON) errors.reason = `At most ${MAX_REASON} characters.`;
  return errors;
}

/* ------------------------------------------------------------------------------ small derivations */

/** Zone selection also decides the governorate the address carries (checkout stores the zone's label there). */
export function setZone(draft: EditorDraft, zoneId: string, zoneName: string | undefined): EditorDraft {
  return { ...draft, zoneId, customZone: { ...draft.customZone, enabled: false }, address: { ...draft.address, governorate: zoneName ?? draft.address.governorate } };
}

/** The address is left alone: "Uber" is not a governorate, so staff change that field themselves when the order goes somewhere else. */
export function setCustomZone(draft: EditorDraft, change: Partial<Pick<EditorDraft["customZone"], "name" | "fee">> = {}): EditorDraft {
  return { ...draft, customZone: { ...draft.customZone, ...change, enabled: true } };
}

/**
 * Switching to delivery on an order that had no address starts from the contact, so staff do not retype what the
 * order already knows. An address that already has a recipient is left exactly as it is.
 */
export function setMode(draft: EditorDraft, mode: EditFulfilmentMode): EditorDraft {
  if (mode === draft.mode) return draft;
  const address = mode === "DELIVERY" && !draft.address.recipientName && !draft.address.phone
    ? { ...EMPTY_ADDRESS, ...draft.address, recipientName: draft.contact.name, phone: draft.contact.phone }
    : draft.address;
  return { ...draft, mode, address };
}

/** The quantity as a number when it is a valid one — for "× n" displays; never used for money. */
export const lineQuantity = (line: EditorLine): number | undefined => {
  const n = quantityOf(line);
  return Number.isInteger(n) && n >= 1 && n <= MAX_QUANTITY ? n : undefined;
};

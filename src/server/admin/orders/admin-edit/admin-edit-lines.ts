import { ConflictError } from "@kira-joo/backend-toolkit-core";
import { toMoney, type Money } from "@kira-joo/toolkit-common";
import mongoose from "mongoose";
import type { ProductSchema } from "../../../catalog/product.schema";
import type { VariantSchema } from "../../../catalog/variant.schema";
import type { OrderLineSchema } from "../../../commerce/order.schema";
import type { StockReservation } from "../../../engines/order-placement/reserve-stock";
import { resolvePurchasability } from "../../../engines/purchasability/resolve-purchasability";
import { normalizeImageUrl } from "../../../commerce/custom-item-image";
import { editLineSnapshot } from "../edit-order/line-pricing";
import { isCustomLine } from "../../../commerce/is-custom-line";
import type { DraftCustomLine, DraftLine, StockMovementQuote } from "./admin-edit.types";

/** The catalog as the edit sees it: every variant (and product) the order has or the draft names, as they are right now. */
export interface EditCatalog {
  variants: Map<string, VariantSchema>;
  products: Map<string, ProductSchema>;
}

/** A line as the edit leaves it. `_id` is present for a line that already existed (retained, possibly changed), absent for a new one. */
export interface PlannedLine {
  _id?: mongoose.Types.ObjectId;
  lineNumber: number;
  /** "CUSTOM": a staff-added item with no variant, product, SKU or cost — it never moves stock. */
  kind?: "CUSTOM";
  customName?: { ar?: string; en?: string };
  variantId?: mongoose.Types.ObjectId;
  productId?: mongoose.Types.ObjectId;
  sku?: string;
  productName: string;
  variantDescription: string;
  imageUrl?: string;
  /** A custom line's uploaded picture (see `OrderLineSchema.imagePublicId`). */
  imagePublicId?: string;
  unitCost?: Money;
  quantity: number;
  unitPrice: Money;
  lineTotal: Money;
  priceOverridden: boolean;
  note?: string;
  /** Re-snapshotted from the catalog: a new line, or an existing line whose variant was changed. */
  resnapshotted: boolean;
}

const key = (id: unknown) => String(id).toLowerCase();

const trimmed = (value: string | undefined) => value?.trim() || undefined;

/** The variant ids a draft and the order it edits touch — catalog lines only; a custom line has no catalog entry. */
export function catalogVariantIds(previous: OrderLineSchema[], draft: DraftLine[]): string[] {
  return [
    ...previous.filter((line) => !isCustomLine(line) && line.variantId).map((line) => String(line.variantId)),
    ...draft.flatMap((line) => (line.kind === "CUSTOM" ? [] : [line.variantId])),
  ];
}

/** A custom line's name in the order's locale, falling back to the other language. */
function resolveCustomName(name: { ar?: string; en?: string }, locale: "ar" | "en"): string {
  return trimmed(name[locale]) ?? trimmed(name[locale === "ar" ? "en" : "ar"]) ?? "";
}

/** The picture the edit leaves a custom line with: omitted keeps the line's own, `null` removes it. */
function planCustomImage(image: DraftCustomLine["image"], original: OrderLineSchema | undefined): Pick<PlannedLine, "imageUrl" | "imagePublicId"> {
  if (image === null) return {};
  if (image === undefined) {
    return { ...(original?.imageUrl ? { imageUrl: original.imageUrl } : {}), ...(original?.imagePublicId ? { imagePublicId: original.imagePublicId } : {}) };
  }
  const imageUrl = normalizeImageUrl(image.url);
  if (!imageUrl) throw new ConflictError("The picture of a custom item needs a full https link.");
  return { imageUrl, ...(image.publicId ? { imagePublicId: image.publicId } : {}) };
}

function planCustomLine(entry: DraftCustomLine, original: OrderLineSchema | undefined, nextNumber: () => number, locale: "ar" | "en"): PlannedLine {
  const customName = { ...(trimmed(entry.name.ar) ? { ar: trimmed(entry.name.ar) } : {}), ...(trimmed(entry.name.en) ? { en: trimmed(entry.name.en) } : {}) };
  const productName = resolveCustomName(customName, locale);
  if (!productName) throw new ConflictError("A custom item needs a name.");
  const unitPrice = toMoney(entry.unitPrice);
  const note = entry.note === undefined ? original?.note : trimmed(entry.note);
  const description = entry.description === undefined ? original?.variantDescription ?? "" : entry.description.trim();
  return {
    ...(original ? { _id: original._id } : {}), lineNumber: original ? original.lineNumber : nextNumber(), kind: "CUSTOM", customName, productName,
    variantDescription: description, quantity: entry.quantity, unitPrice, lineTotal: unitPrice.mul(entry.quantity), priceOverridden: true,
    ...planCustomImage(entry.image, original), ...(note ? { note } : {}), resnapshotted: false,
  };
}

/**
 * Turns the draft's complete line set into the order's new lines.
 *
 * - An existing line (`lineId`) of the SAME variant keeps its whole snapshot — name, SKU, image, cost and price — and
 *   changes only quantity, note and (when staff typed a different price) its unit price. It needs no catalog entry:
 *   a line whose product was deleted can stay exactly as it is.
 * - An existing line given a DIFFERENT variant, and a new line, are snapshotted from the catalog now (name, SKU,
 *   variant description, image, product, cost, catalog price). The variant must exist (409 otherwise).
 * - A price typed by staff is an override. It only counts as one when it differs from what the line would otherwise
 *   cost, so a console that echoes every price back never marks a line overridden by accident.
 */
export function planLines(input: { previous: OrderLineSchema[]; draft: DraftLine[]; catalog: EditCatalog; locale: "ar" | "en" }): PlannedLine[] {
  const { previous, draft, catalog, locale } = input;
  const existing = new Map(previous.map((line) => [key(line._id), line]));
  const used = new Set<string>();
  let nextLineNumber = Math.max(0, ...previous.map((line) => line.lineNumber));
  const nextNumber = () => ++nextLineNumber;

  return draft.map((entry) => {
    const original = entry.lineId ? existing.get(key(entry.lineId)) : undefined;
    if (entry.lineId) {
      if (!original) throw new ConflictError("A line in the draft does not belong to this order. Reopen the editor to review the latest order.");
      if (used.has(key(entry.lineId))) throw new ConflictError("The same order line appears twice in the draft.");
      used.add(key(entry.lineId));
    }
    if (entry.kind === "CUSTOM") {
      if (original && !isCustomLine(original)) throw new ConflictError("A custom item cannot replace a catalog line. Remove the line and add the custom item instead.");
      return planCustomLine(entry, original, nextNumber, locale);
    }
    if (original && isCustomLine(original)) throw new ConflictError("A catalog item cannot replace a custom item. Remove the line and add the product instead.");
    const variantKey = key(entry.variantId);
    const variant = catalog.variants.get(variantKey);
    const sameVariant = original !== undefined && original.variantId !== undefined && key(original.variantId) === variantKey;
    const provided = entry.unitPrice === undefined ? undefined : toMoney(entry.unitPrice);
    const note = entry.note === undefined ? original?.note : entry.note.trim() || undefined;

    if (original && sameVariant) {
      const changed = provided !== undefined && !provided.equals(original.unitPrice);
      const unitPrice = changed ? provided : original.unitPrice;
      return {
        _id: original._id, lineNumber: original.lineNumber, variantId: original.variantId, productId: original.productId,
        sku: original.sku, productName: original.productName, variantDescription: original.variantDescription, imageUrl: original.imageUrl,
        unitCost: original.unitCost, quantity: entry.quantity, unitPrice, lineTotal: unitPrice.mul(entry.quantity),
        priceOverridden: changed ? (variant ? !provided.equals(variant.price) : true) : original.priceOverridden ?? false,
        ...(note ? { note } : {}), resnapshotted: false,
      };
    }

    const product = variant && catalog.products.get(key(variant.productId));
    if (!variant || !product) throw new ConflictError("An item in the draft no longer exists in the catalog. Search again and choose an available product.");
    const snapshot = editLineSnapshot(product, variant, locale);
    const unitPrice = provided ?? variant.price;
    return {
      ...(original ? { _id: original._id } : {}),
      lineNumber: original ? original.lineNumber : nextNumber(),
      variantId: snapshot.variantId, productId: snapshot.productId, sku: snapshot.sku, productName: snapshot.productName,
      variantDescription: snapshot.variantDescription, imageUrl: snapshot.imageUrl, unitCost: snapshot.unitCost,
      quantity: entry.quantity, unitPrice, lineTotal: unitPrice.mul(entry.quantity),
      priceOverridden: provided !== undefined && !provided.equals(variant.price),
      ...(note ? { note } : {}), resnapshotted: true,
    };
  });
}

export interface StockPlan {
  additions: StockReservation[];
  releases: StockReservation[];
  movements: StockMovementQuote[];
  warnings: string[];
}

/**
 * The stock the edit moves: per VARIANT, by the net change in quantity across all the order's lines (duplicates
 * aggregate, a variant change is a release of the old variant plus a reservation of the new one), in canonical sorted
 * order. A quantity added must be purchasable now (the stock itself is guarded atomically when it is reserved).
 *
 * A variant that no longer exists cannot be given its stock back: that is reported as a warning rather than
 * blocking the correction of an order that still lists it.
 */
export function reconcileStock(input: { previous: OrderLineSchema[]; planned: PlannedLine[]; catalog: EditCatalog }): StockPlan {
  const { previous, planned, catalog } = input;
  const before = new Map<string, { quantity: number; sku: string; id: mongoose.Types.ObjectId }>();
  const after = new Map<string, { quantity: number; sku: string; id: mongoose.Types.ObjectId }>();
  const add = (into: typeof before, line: { variantId?: mongoose.Types.ObjectId; kind?: "CUSTOM"; sku?: string; quantity: number }) => {
    // A custom line has no variant and never touches stock.
    if (line.kind === "CUSTOM" || !line.variantId) return;
    const entry = into.get(key(line.variantId));
    if (entry) entry.quantity += line.quantity;
    else into.set(key(line.variantId), { quantity: line.quantity, sku: line.sku ?? "", id: line.variantId });
  };
  for (const line of previous) add(before, line);
  for (const line of planned) add(after, line);

  const additions: StockReservation[] = [];
  const releases: StockReservation[] = [];
  const warnings: string[] = [];
  const ids = [...new Set([...before.keys(), ...after.keys()])].sort();
  for (const id of ids) {
    const delta = (after.get(id)?.quantity ?? 0) - (before.get(id)?.quantity ?? 0);
    if (delta === 0) continue;
    const ref = (after.get(id) ?? before.get(id))!;
    const variant = catalog.variants.get(id);
    if (delta > 0) {
      const product = variant && catalog.products.get(key(variant.productId));
      if (!variant || !product || !resolvePurchasability({
        productLifecycle: product.lifecycle, discontinued: variant.discontinued, stock: variant.stock, backorderPolicy: "DENY", requestedQuantity: delta,
      }).purchasable) throw new ConflictError(`Variant ${ref.sku} is unavailable in the additional quantity requested.`);
      additions.push({ variantId: variant._id, quantity: delta, backorderPolicy: "DENY" });
    } else if (!variant) {
      warnings.push(`Variant ${ref.sku} no longer exists, so ${-delta} unit(s) of its stock could not be released.`);
    } else {
      releases.push({ variantId: variant._id, quantity: -delta, backorderPolicy: "DENY" });
    }
  }
  const movements: StockMovementQuote[] = [
    ...additions.map(({ variantId, quantity }) => ({ variantId: String(variantId), sku: (after.get(key(variantId)) ?? before.get(key(variantId)))!.sku, delta: -quantity })),
    ...releases.map(({ variantId, quantity }) => ({ variantId: String(variantId), sku: (after.get(key(variantId)) ?? before.get(key(variantId)))!.sku, delta: quantity })),
  ].sort((a, b) => a.variantId.localeCompare(b.variantId));
  return { additions, releases, movements, warnings };
}

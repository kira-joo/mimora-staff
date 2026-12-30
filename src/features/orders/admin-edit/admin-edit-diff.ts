import type { DraftAddress, OrderSnapshot, SnapshotLine } from "src/api/order-admin-edit.endpoints";

/*
 * What an edit changes, read off the server's own before/after snapshots — never recomputed from the form, so the
 * review shows exactly what the save will write. Pure.
 */

export type LineChangeField = "variant" | "name" | "description" | "quantity" | "price" | "note" | "image";

export type LineChange =
  | { type: "added"; line: SnapshotLine }
  | { type: "removed"; line: SnapshotLine }
  | { type: "changed"; before: SnapshotLine; after: SnapshotLine; fields: LineChangeField[] };

export interface FieldChange {
  label: string;
  before: string;
  after: string;
}

export interface SnapshotDiff {
  lines: LineChange[];
  fields: FieldChange[];
}

const dash = "—";
const clean = (value: string | undefined) => (value && value.trim() ? value.trim() : dash);

export function addressLine(address: DraftAddress | undefined): string {
  if (!address) return dash;
  return [address.recipientName, address.addressLine1, address.addressLine2, address.city, address.governorate, address.postalCode, address.phone].filter(Boolean).join(", ") || dash;
}

/** The zone's name, marked when staff typed it for this order: a custom "Giza" at its own price is not the store's Giza. */
const zoneLabel = ({ zone, zoneCustom }: OrderSnapshot["fulfilment"]) => (zoneCustom && zone ? `${zone} (custom)` : clean(zone));

const customNameOf = (line: SnapshotLine) => ({ en: line.customName?.en ?? "", ar: line.customName?.ar ?? "" });

function changedLineFields(before: SnapshotLine, after: SnapshotLine): LineChangeField[] {
  const fields: LineChangeField[] = [];
  if (before.kind === "CUSTOM" || after.kind === "CUSTOM") {
    // A custom item has no variant: its name and description are what staff edit instead.
    if (JSON.stringify(customNameOf(before)) !== JSON.stringify(customNameOf(after))) fields.push("name");
    if (before.variantDescription !== after.variantDescription) fields.push("description");
    if ((before.imageUrl ?? "") !== (after.imageUrl ?? "")) fields.push("image");
  } else if (before.variantId !== after.variantId) fields.push("variant");
  if (before.quantity !== after.quantity) fields.push("quantity");
  if (before.unitPrice !== after.unitPrice) fields.push("price");
  if ((before.note ?? "") !== (after.note ?? "")) fields.push("note");
  return fields;
}

export function diffLines(before: SnapshotLine[], after: SnapshotLine[]): LineChange[] {
  const afterById = new Map(after.filter((line) => line.lineId).map((line) => [line.lineId as string, line]));
  const beforeIds = new Set(before.map((line) => line.lineId).filter(Boolean));
  const changes: LineChange[] = [];
  for (const line of before) {
    const next = line.lineId ? afterById.get(line.lineId) : undefined;
    if (!next) {
      changes.push({ type: "removed", line });
      continue;
    }
    const fields = changedLineFields(line, next);
    if (fields.length > 0) changes.push({ type: "changed", before: line, after: next, fields });
  }
  for (const line of after) if (!line.lineId || !beforeIds.has(line.lineId)) changes.push({ type: "added", line });
  return changes;
}

export function diffSnapshots(before: OrderSnapshot, after: OrderSnapshot): SnapshotDiff {
  const fields: FieldChange[] = [];
  const push = (label: string, from: string, to: string) => {
    if (from !== to) fields.push({ label, before: from, after: to });
  };
  push("Contact name", clean(before.contact.name), clean(after.contact.name));
  push("Contact phone", clean(before.contact.phone), clean(after.contact.phone));
  push("Contact email", clean(before.contact.email), clean(after.contact.email));
  push("Fulfilment", before.fulfilment.mode === "DELIVERY" ? "Delivery" : "Pickup", after.fulfilment.mode === "DELIVERY" ? "Delivery" : "Pickup");
  push("Delivery zone", zoneLabel(before.fulfilment), zoneLabel(after.fulfilment));
  push("Delivery address", addressLine(before.fulfilment.address), addressLine(after.fulfilment.address));
  push("Pickup location", clean(before.fulfilment.pickupLocation?.name), clean(after.fulfilment.pickupLocation?.name));
  push("Delivery instructions", clean(before.fulfilment.deliveryInstructions), clean(after.fulfilment.deliveryInstructions));
  push("Gift message", clean(before.giftMessage), clean(after.giftMessage));
  push("Order notes", clean(before.notes), clean(after.notes));
  return { lines: diffLines(before.lines, after.lines), fields };
}

/** "Promotion SUMMER10", "Manual discount — price match", or nothing. */
export function discountSourceLabel(source: OrderSnapshot["discountSource"]): string | undefined {
  if (source.kind === "PROMOTION") return `Promotion ${source.code}`;
  if (source.kind === "MANUAL") return source.reason ? `Manual discount — ${source.reason}` : "Manual discount";
  return undefined;
}

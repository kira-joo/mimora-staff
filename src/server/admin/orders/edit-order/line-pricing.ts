import { ConflictError } from "@kira-joo/backend-toolkit-core";
import { resolveLocalized } from "@kira-joo/toolkit-common";
import type { VariantSchema } from "../../../catalog/variant.schema";
import type { ProductSchema } from "../../../catalog/product.schema";
import type { OrderLineSchema } from "../../../commerce/order.schema";
import { productRepository, variantRepository } from "../../../core/repositories";
import { resolvePurchasability } from "../../../engines/purchasability/resolve-purchasability";
import type { StockReservation } from "../../../engines/order-placement/reserve-stock";

type DraftLine = { variantId: string; quantity: number };
export type RevisedLine = Omit<OrderLineSchema, "_id" | "lineDiscount"> & { _id?: OrderLineSchema["_id"] };

/**
 * `moveStock: false` — the order no longer holds stock the shop could give back or take (goods have left, or it was
 * cancelled and its stock already released). The lines and totals are still revised, but no reservation or release is
 * produced and the catalog is not asked whether the extra quantity is in stock; an unchanged line needs no catalog entry.
 */
export async function priceEditLines(previous: OrderLineSchema[], target: DraftLine[] | undefined, locale: "ar" | "en", reprice: boolean, moveStock = true) {
  const old = new Map(previous.map((line) => [String(line.variantId), line]));
  const requested = target ?? previous.map((line) => ({ variantId: String(line.variantId), quantity: line.quantity }));
  const quantities = new Map(requested.map((line) => [line.variantId.toLowerCase(), line.quantity]));
  if (new Set(requested.map((line) => line.variantId.toLowerCase())).size !== requested.length || old.size !== previous.length) {
    throw new ConflictError("An order must have at most one line per variant to recalculate it.");
  }

  const ids = [...new Set([...old.keys(), ...quantities.keys()])];
  const variants = new Map((await variantRepository.findByIds(ids)).map((variant) => [String(variant._id), variant] as const));
  const products = new Map((await productRepository.findByIds([...new Set([...variants.values()].map((variant) => String(variant.productId)))]))
    .map((product) => [String(product._id), product] as const));
  const additions: StockReservation[] = [];
  const releases: StockReservation[] = [];
  for (const id of ids) {
    const delta = (quantities.get(id) ?? 0) - (old.get(id)?.quantity ?? 0);
    if (!delta || !moveStock) continue;
    const variant = variants.get(id);
    if (!variant) throw new ConflictError("An edited variant no longer exists. Stock cannot be reconciled.");
    const reservation = { variantId: variant._id, quantity: Math.abs(delta), backorderPolicy: "DENY" as const };
    if (delta > 0) {
      const product = products.get(String(variant.productId));
      if (!product || !resolvePurchasability({
        productLifecycle: product.lifecycle, discontinued: variant.discontinued, stock: variant.stock, backorderPolicy: "DENY", requestedQuantity: delta,
      }).purchasable) throw new ConflictError(`Variant ${variant.sku} is unavailable in the additional quantity requested.`);
      additions.push(reservation);
    } else {
      releases.push(reservation);
    }
  }

  let nextLineNumber = Math.max(0, ...previous.map((line) => line.lineNumber));
  const lines: RevisedLine[] = [];
  for (const [id, quantity] of quantities) {
    const original = old.get(id);
    const variant = variants.get(id);
    const product = variant && products.get(String(variant.productId));
    // An untouched line of an order that holds no stock keeps its own snapshot; it never needs the catalog.
    const needsCatalog = moveStock || reprice || !original;
    if (needsCatalog && (!variant || !product)) throw new ConflictError("An order item no longer has a catalog price.");
    if (original) {
      const unitPrice = reprice ? variant!.price : original.unitPrice;
      lines.push({
        _id: original._id, orderId: original.orderId, lineNumber: original.lineNumber, variantId: original.variantId,
        productId: original.productId ?? product?._id, sku: original.sku, productName: original.productName,
        variantDescription: original.variantDescription, quantity, unitPrice, lineTotal: unitPrice.mul(quantity),
        unitCost: original.unitCost, promotionCode: original.promotionCode, imageUrl: original.imageUrl,
      });
    } else {
      const snapshot = editLineSnapshot(product!, variant!, locale);
      // A nonempty placed order provides the owning order id. The service validates this before pricing.
      lines.push({ ...snapshot, orderId: previous[0].orderId, lineNumber: ++nextLineNumber, quantity, lineTotal: variant!.price.mul(quantity) });
    }
  }
  return { lines, products, variants, additions, releases };
}

export function editLineSnapshot(product: ProductSchema, variant: VariantSchema, locale: "ar" | "en") {
  const productName = resolveLocalized(product.name, locale);
  const variantDescription = variant.optionValues.map((option) => {
    const label = product.optionAxes?.find((axis) => axis.key === option.key)?.values?.find((value) => value.key === option.value)?.label;
    return (label && resolveLocalized(label, locale)) || option.value;
  }).join(" / ") || productName;
  return { variantId: variant._id, productId: product._id, sku: variant.sku, productName, variantDescription, unitPrice: variant.price, unitCost: variant.costPrice,
    // A line added by the edit snapshots the product image now; lines that already existed keep their own snapshot.
    imageUrl: (product.images?.[0] ?? product.listing?.primaryImage)?.secureUrl };
}

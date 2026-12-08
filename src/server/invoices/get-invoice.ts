import type mongoose from "mongoose";
import { NotFoundError } from "@kira-joo/backend-toolkit-core";
import { withTransaction } from "@kira-joo/backend-toolkit-mongoose";
import { orderSnapshotOptions, readOrderLines } from "../commerce/read-order-lines";
import type { OrderSchema } from "../commerce/order.schema";
import { customerRepository, orderRepository, returnRepository } from "../core/repositories";
import { resolveLineProducts } from "../admin/orders/resolve-line-products";
import { buildInvoiceView, type InvoiceView } from "./build-invoice-view";

/**
 * Loads what `buildInvoiceView` needs for an order already authorised by the caller, and builds the invoice.
 *
 * The caller owns access control — the console route checks `Order.readOne`; the storefront route resolves the
 * order through `resolveOrderAccess` (the owning customer's session, or the guest's access token, otherwise the same
 * 404 as a missing order). This function never decides who may see an invoice; it only refuses to invent one for an
 * order that has none.
 */
export async function getInvoiceForOrder(order: OrderSchema): Promise<InvoiceView> {
  const snapshot = await withTransaction(async (tx) => {
    const current = await readOrderLines({ _id: order._id });
    // Only a refunded return has money to show.
    const returns = await returnRepository.findAll({ where: { orderId: order._id, status: "REFUNDED" } });
    return tx.complete({ ...current, returns });
  }, orderSnapshotOptions);
  return buildSnapshotInvoice(snapshot);
}

async function buildSnapshotInvoice({ order, lines, returns }: Awaited<ReturnType<typeof readOrderLines>> & {
  returns: Awaited<ReturnType<typeof returnRepository.findAll>>;
}): Promise<InvoiceView> {

  // A signed-in customer's pickup order has no guest contact and no delivery recipient: the account is the only name there is.
  const needsAccount = Boolean(order.customerId && !order.guestName && !order.fulfilment.addressSnapshot);
  const customer = needsAccount ? await customerRepository.findOne({ where: { _id: order.customerId }, skipThrowError: true }) : null;

  const lineImages = await resolveMissingLineImages(lines);

  const view = buildInvoiceView({
    order,
    lines,
    lineImages,
    returnRefunds: returns.flatMap((entry) => (entry.refundAmount ? [{ returnNumber: entry.returnNumber, amount: entry.refundAmount, at: entry.processedAt, reference: entry.refundReference }] : [])),
    accountContact: customer ? { name: customer.name, phone: customer.phone, email: customer.email } : undefined,
  });
  if (!view) throw new NotFoundError("This order has no invoice.");
  return view;
}

/**
 * Thumbnails for the lines that carry no `imageUrl` snapshot (orders placed before it existed), read from the catalog as it
 * is today — a display fallback only; the snapshot always wins in the builder. One batched `resolveLineProducts` for all
 * such lines (one product query, plus one variant query only for lines that predate `productId`), and no query at all when
 * every line has its own snapshot. A deleted product simply yields no entry, and that line prints a placeholder.
 */
async function resolveMissingLineImages(lines: ReadonlyArray<{ lineNumber: number; variantId: mongoose.Types.ObjectId; productId?: mongoose.Types.ObjectId; imageUrl?: string }>): Promise<Map<number, string>> {
  const missing = lines.filter((line) => !line.imageUrl);
  const images = new Map<number, string>();
  if (missing.length === 0) return images;
  const products = await resolveLineProducts(missing.map(({ lineNumber, variantId, productId }) => ({ lineNumber, variantId, productId })));
  for (const [lineNumber, product] of products) if (product.imageUrl) images.set(lineNumber, product.imageUrl);
  return images;
}

/** Console: an invoice by order id. 404 for an unknown order and for an order placed before invoices existed. */
export async function getInvoiceByOrderId(orderId: string): Promise<InvoiceView> {
  const order = await orderRepository.findOne({ where: { _id: orderId } });
  return getInvoiceForOrder(order);
}

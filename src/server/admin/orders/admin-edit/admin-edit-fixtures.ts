import { AssetProviderType } from "@kira-joo/toolkit-common";
import { Decimal } from "decimal.js";
import mongoose from "mongoose";
import { ProductModel } from "../../../catalog/product.schema";
import { StockMovementModel } from "../../../catalog/stock-movement.schema";
import { VariantModel } from "../../../catalog/variant.schema";
import { CartLineModel, buildCartLineIdentityKey } from "../../../commerce/cart-line.schema";
import { CartModel } from "../../../commerce/cart.schema";
import { OrderLineModel, OrderModel } from "../../../commerce/order.schema";
import { OrderSequenceModel } from "../../../commerce/order-sequence.schema";
import { PaymentProofModel } from "../../../commerce/payment-proof.schema";
import { PromotionModel } from "../../../commerce/promotion.schema";
import { PageModel } from "../../../content/page.schema";
import { ActivityLogModel } from "../../../core/activity-log.schema";
import { DeliveryZoneModel } from "../../../fulfilment/delivery-zone.schema";
import { FulfilmentSettingsModel } from "../../../fulfilment/fulfilment-settings.schema";
import { OperatingHoursModel } from "../../../fulfilment/operating-hours.schema";
import { PaymentSettingsModel } from "../../../fulfilment/payment-settings.schema";
import { PickupLocationModel } from "../../../fulfilment/pickup-location.schema";
import { placeOrderService } from "../../../shop/order/place-order";
import type { AdminEditSaveDto } from "../../dto/admin-edit-order.dto";
import { getAdminEditableOrder, previewAdminOrderEdit, saveAdminOrderEdit } from "./admin-edit";
import type { AdminEditableOrder, AdminOrderDraft } from "./admin-edit.types";

/** Shared by the Admin Order Editor's service-level and route-level integration tests: a real store, real placement, real editor. */
export const placedAt = new Date("2026-08-27T12:00:00Z"); // Thursday, before the 14:00 cutoff in Cairo
export const editedAt = new Date("2026-09-10T09:00:00Z");
export const staffId = new mongoose.Types.ObjectId().toString();
export const num = (value: unknown) => Number(String(value));

const MODELS = [
  OrderModel, OrderLineModel, OrderSequenceModel, PaymentProofModel, StockMovementModel, ActivityLogModel, CartModel, CartLineModel, PageModel, PromotionModel,
  VariantModel, ProductModel, FulfilmentSettingsModel, PaymentSettingsModel, DeliveryZoneModel, OperatingHoursModel, PickupLocationModel,
];
export const wipe = () => Promise.all(MODELS.map((model) => (model as unknown as typeof CartModel).deleteMany({})));

const image = (secureUrl: string) => ({ provider: AssetProviderType.CLOUDINARY, publicId: secureUrl, format: "jpg", width: 10, height: 10, bytes: 1, secureUrl });

export interface World {
  /** Variant A: 100.00, stock 10, cost 40. B: 50.00, stock 5. GIFT: a regular product (a gift box) 45.00, stock 4. All published, each with its own image. */
  A: mongoose.Document & { _id: mongoose.Types.ObjectId; productId: mongoose.Types.ObjectId };
  B: World["A"];
  GIFT: World["A"];
  zones: { cairo: { _id: mongoose.Types.ObjectId }; aswan: { _id: mongoose.Types.ObjectId } };
  pickup: { _id: mongoose.Types.ObjectId };
}

export async function seedWorld(options: { tax?: { mode: "ADDED" | "INCLUDED"; rate: number }; giftWrapFee?: string | null; maxDaysAhead?: number } = {}): Promise<World> {
  await FulfilmentSettingsModel.create({
    deliveryEnabled: true, pickupEnabled: true, shippingFeeMode: "BY_ZONE", defaultDispatchLeadDays: 1, cutoffTime: "14:00", maxDaysAhead: options.maxDaysAhead ?? 365,
    customerCancelWindowMinutes: 30, tax: options.tax ?? { mode: "ADDED", rate: 0 }, allowGuestCheckout: true,
    ...(options.giftWrapFee === null ? {} : { giftWrapEnabled: true, giftWrapFee: new Decimal(options.giftWrapFee ?? "30.00") }),
  });
  await PaymentSettingsModel.create({ methods: [{ method: "INSTAPAY", enabled: true, order: 0, requiresProof: true, requiresProviderIntegration: false, destination: { number: "01000000000" } }] });
  await PageModel.create({ slug: "terms", title: { en: "Terms", ar: "شروط" }, content: { en: "T", ar: "ش" }, published: true, version: 1 });
  const [cairo, aswan] = await DeliveryZoneModel.create([
    { name: { en: "Cairo", ar: "القاهرة" }, fee: new Decimal("25.00"), leadDays: 2, active: true, order: 0 },
    { name: { en: "Aswan", ar: "أسوان" }, fee: new Decimal("60.00"), leadDays: 6, active: true, order: 1 },
  ]);
  await OperatingHoursModel.create({ weekly: [0, 1, 2, 3, 4].map((weekday) => ({ weekday, ranges: [{ open: "09:00", close: "17:00" }] })), exceptions: [] });
  const pickup = await PickupLocationModel.create({ name: { en: "Shop", ar: "متجر" }, address: { en: "1 St", ar: "١" }, phone: "555-0100", active: true });
  const make = async (name: string, sku: string, price: string, stock: number, cost?: string) => {
    const product = await ProductModel.create({
      slug: `p-${new mongoose.Types.ObjectId()}`, categoryId: new mongoose.Types.ObjectId(), name: { en: name, ar: `${name}-ar` }, lifecycle: "published", images: [image(`https://img.test/${sku}.jpg`)],
    });
    return VariantModel.create({ productId: product._id, sku, variantKey: `k-${sku}`, stock, price: new Decimal(price), backorderPolicy: "DENY", ...(cost ? { costPrice: new Decimal(cost) } : {}) });
  };
  return {
    A: (await make("Alpha", "SKU-A", "100.00", 10, "40.00")) as never, B: (await make("Beta", "SKU-B", "50.00", 5)) as never, GIFT: (await make("Gift Box", "SKU-GIFT", "45.00", 4)) as never,
    zones: { cairo: cairo as never, aswan: aswan as never }, pickup: pickup as never,
  };
}

export interface PlaceOptions {
  mode?: "DELIVERY" | "PICKUP";
  lines?: Array<{ variant: { _id: mongoose.Types.ObjectId }; quantity: number }>;
  promotionCode?: string;
  giftWrap?: boolean;
  /** Guest orders hold an access token; customer orders do not. Default: a guest. */
  contact?: { name: string; phone: string; email?: string };
}

/** A real order through the real placement service. Default: guest, delivery to Cairo (25.00), 2 × Alpha = 200.00 → total 225.00, status PLACED, INSTAPAY / AWAITING_PAYMENT. */
export async function placeGuestOrder(world: World, options: PlaceOptions = {}) {
  const mode = options.mode ?? "DELIVERY";
  const cartToken = `cart-${new mongoose.Types.ObjectId()}`;
  const cart = await CartModel.create({
    cartToken, ...(options.giftWrap ? { giftWrap: true } : {}), ...(options.promotionCode ? { appliedPromotionCode: options.promotionCode } : {}),
    fulfilmentDraft: mode === "DELIVERY"
      ? { mode, address: { recipientName: "Sara", phone: "+201001112223", addressLine1: "9 Test St", city: "Cairo", governorate: "Cairo" } }
      : { mode, pickupLocationId: world.pickup._id },
  });
  for (const line of options.lines ?? [{ variant: world.A, quantity: 2 }]) {
    await CartLineModel.create({ cartId: cart._id, variantId: line.variant._id, quantity: line.quantity, lineIdentityKey: buildCartLineIdentityKey(cart._id, line.variant._id, undefined) });
  }
  const placed = await placeOrderService({
    guest: { cartToken, contact: options.contact ?? { name: "Sara", phone: "+201001112223", email: "sara@example.com" } },
    paymentMethod: "INSTAPAY", termsVersionAccepted: 1, idempotencyKey: `k-${new mongoose.Types.ObjectId()}`, locale: "en", now: placedAt,
  });
  return { orderId: placed.orderId, orderNumber: placed.orderNumber };
}

export const reload = (id: string) => OrderModel.findById(id).lean();
export const linesOf = (id: string) => OrderLineModel.find({ orderId: id }).sort({ lineNumber: 1 }).lean();
export const stockOf = async (variant: { _id: mongoose.Types.ObjectId }) => (await VariantModel.findById(variant._id).lean())!.stock;

export type DraftMutation = (draft: AdminOrderDraft, editable: AdminEditableOrder) => AdminOrderDraft | void;

/** Opens the editor, applies a change to its draft, previews it and saves it — the same three calls the console makes. */
export async function editOrder(orderId: string, mutate: DraftMutation, options: { reason?: string; at?: Date } = {}) {
  const editable = await getAdminEditableOrder(orderId);
  const draft = structuredClone(editable.draft);
  const next = mutate(draft, editable) ?? draft;
  const at = options.at ?? editedAt;
  const quote = await previewAdminOrderEdit(orderId, { revision: editable.revision, draft: next } as never, at, staffId);
  const body = { revision: editable.revision, draft: next, quoteDigest: quote.digest, ...(options.reason ? { reason: options.reason } : {}) } as unknown as AdminEditSaveDto;
  const saved = await saveAdminOrderEdit(orderId, body, staffId, at);
  return { editable, quote, saved, draft: next };
}

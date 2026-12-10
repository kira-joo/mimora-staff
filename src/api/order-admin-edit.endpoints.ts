import { MethodType, type Endpoint, type PaginatedResponse } from "@kira-joo/frontend-toolkit-core";

import type {
  AdminEditQuote, AdminEditResult, AdminEditableOrder, AdminOrderDraft, DiscountSource, DraftAddress, DraftContact, DraftCatalogLine, DraftCustomLine, DraftDiscount, DraftLine, OrderSnapshot, PaymentPicture,
  SnapshotLine, StockMovementQuote,
} from "src/server/admin/orders/admin-edit/admin-edit.types";

/*
 * Wire types of the Admin Order Editor — `/api/admin/orders/:id/admin-edit`. Money is a decimal string ("123.00"),
 * never a number. They are the server's own types (type-only import, like the other staff endpoint files), so a
 * contract change on the backend is a compile error here rather than a silent mismatch at runtime.
 */
export type {
  AdminEditQuote, AdminEditResult, AdminEditableOrder, AdminOrderDraft, DiscountSource, DraftAddress, DraftContact, DraftCatalogLine, DraftCustomLine, DraftDiscount, DraftLine, OrderSnapshot, PaymentPicture, SnapshotLine,
};
export type StockMovement = StockMovementQuote;
export type EditFulfilmentMode = AdminOrderDraft["fulfilment"]["mode"];
export type EditorOptions = AdminEditableOrder["options"];

export interface PreviewAdminEditBody {
  revision: string;
  draft: AdminOrderDraft;
}

export interface SaveAdminEditBody extends PreviewAdminEditBody {
  quoteDigest: string;
  reason?: string;
}

const url = "/admin/orders/:id/admin-edit";

export const getAdminEditableOrderEndpoint: Endpoint<{ params: { id: string }; returnType: AdminEditableOrder }> = { url, methodType: MethodType.GET };
export const previewAdminEditEndpoint: Endpoint<{ params: { id: string }; body: PreviewAdminEditBody; returnType: AdminEditQuote }> = { url, methodType: MethodType.POST };
/** Needs an `Idempotency-Key` header (the API answers 400 without one). */
export const saveAdminEditEndpoint: Endpoint<{ params: { id: string }; body: SaveAdminEditBody; returnType: AdminEditResult }> = { url, methodType: MethodType.PUT };

/** The order-scoped catalogue behind "Add product" and the variant picker; it returns only what a picker needs (no cost price). */
export interface EditCatalogProduct { _id: string; name: { ar: string; en: string } }
export interface EditCatalogVariant { id: string; sku: string; price: string; stock: number; imageUrl?: string; options: Array<{ ar: string; en: string }> }

export const searchOrderEditProducts: Endpoint<{ query: { search?: string }; returnType: PaginatedResponse<EditCatalogProduct> }> = {
  url: "/admin/orders/edit-catalog",
  methodType: MethodType.GET,
};
export const listOrderEditVariants: Endpoint<{ query: { productId: string }; returnType: { variants: EditCatalogVariant[] } }> = {
  url: "/admin/orders/edit-catalog",
  methodType: MethodType.GET,
};

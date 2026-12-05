import { MethodType, type Endpoint, type PaginatedResponse } from "@kira-joo/frontend-toolkit-core";
import type { OrderEditDraftDto, SaveOrderEditDto } from "src/server/admin/dto/edit-order.dto";
import type { EditableOrder, OrderEditQuote } from "src/server/admin/orders/edit-order/edit-order";

export type { EditableOrder, OrderEditQuote, OrderEditDraftDto };

/** The order-scoped catalogue returns only what the picker needs (no cost price). */
export interface EditCatalogProduct { _id: string; name: { ar: string; en: string } }
export interface EditCatalogVariant { id: string; sku: string; price: string; stock: number; options: Array<{ ar: string; en: string }> }

/** What saving an edit answers. `deposit` only for an order placed under the deposit policy. */
export interface SavedOrderEdit { orderId: string; total: string; stockAdjusted: boolean; deposit?: OrderEditQuote["deposit"] }

const url = "/admin/orders/:id/edit";
export const getEditableOrderEndpoint: Endpoint<{ params: { id: string }; returnType: EditableOrder }> = { url, methodType: MethodType.GET };
export const previewOrderEditEndpoint: Endpoint<{ params: { id: string }; body: OrderEditDraftDto; returnType: OrderEditQuote }> = { url, methodType: MethodType.POST };
export const saveOrderEditEndpoint: Endpoint<{ params: { id: string }; body: SaveOrderEditDto; returnType: SavedOrderEdit }> = { url, methodType: MethodType.PUT };

export const searchOrderEditProducts: Endpoint<{ query: { search?: string }; returnType: PaginatedResponse<EditCatalogProduct> }> = {
  url: "/admin/orders/edit-catalog", methodType: MethodType.GET,
};
export const listOrderEditVariants: Endpoint<{ query: { productId: string }; returnType: { variants: EditCatalogVariant[] } }> = {
  url: "/admin/orders/edit-catalog", methodType: MethodType.GET,
};

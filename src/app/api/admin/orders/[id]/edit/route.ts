import { AppPermission, CustomPermission } from "src/common/authorization/authorization-registry";
import { OrderEditDraftDto, SaveOrderEditDto } from "src/server/admin/dto/edit-order.dto";
import { getEditableOrder, previewOrderEdit, saveOrderEdit } from "src/server/admin/orders/edit-order/edit-order";
import { MongoIdParamsDto } from "src/server/catalog/dto/mongo-id-params.dto";
import { runIdempotentMutation } from "src/server/core/idempotency/run-idempotent-mutation";
import { createGetRoute, createPutRoute, createReadOnlyPostRoute } from "src/server/core/route-factories";

// Spelled out per handler (not one shared constant): the admin route-coverage test reads each `auth: {…}` block statically.
export const GET = createGetRoute({
  auth: { permissions: [CustomPermission.ORDER_EDIT, AppPermission.ORDER.READ_ONE], permissionMode: "all" },
  params: MongoIdParamsDto,
  handler: async ({ params }) => getEditableOrder(params.id),
});
export const POST = createReadOnlyPostRoute({
  auth: { permissions: [CustomPermission.ORDER_EDIT, AppPermission.ORDER.READ_ONE], permissionMode: "all" },
  params: MongoIdParamsDto, body: OrderEditDraftDto, successStatus: 200,
  handler: async ({ params, body }) => previewOrderEdit(params.id, body, new Date()),
});
export const PUT = createPutRoute({
  auth: { permissions: [CustomPermission.ORDER_EDIT, AppPermission.ORDER.READ_ONE], permissionMode: "all" },
  params: MongoIdParamsDto, body: SaveOrderEditDto,
  handler: async ({ params, body, user, request }) => runIdempotentMutation({
    route: "PUT /api/admin/orders/:id/edit", actorId: user._id.toString(), request,
    fingerprint: { params, body }, mutation: () => saveOrderEdit(params.id, body, user._id.toString(), new Date()),
  }),
});

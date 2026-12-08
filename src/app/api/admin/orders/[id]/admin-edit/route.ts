import { AppPermission, CustomPermission } from "src/common/authorization/authorization-registry";
import { AdminEditPreviewDto, AdminEditSaveDto } from "src/server/admin/dto/admin-edit-order.dto";
import { getAdminEditableOrder, previewAdminOrderEdit, saveAdminOrderEdit } from "src/server/admin/orders/admin-edit/admin-edit";
import { MongoIdParamsDto } from "src/server/catalog/dto/mongo-id-params.dto";
import { runIdempotentMutation } from "src/server/core/idempotency/run-idempotent-mutation";
import { createGetRoute, createPutRoute, createReadOnlyPostRoute } from "src/server/core/route-factories";

/**
 * The Admin Order Editor: GET the editor state, POST a draft for a read-only preview (a quote), PUT to save it.
 * It supersedes nothing — `/orders/:id/edit` (the quantity/address editor) keeps working unchanged.
 */
// Spelled out per handler (not one shared constant): the admin route-coverage test reads each `auth: {…}` block statically.
export const GET = createGetRoute({
  auth: { permissions: [CustomPermission.ORDER_EDIT, AppPermission.ORDER.READ_ONE], permissionMode: "all" },
  params: MongoIdParamsDto,
  handler: async ({ params }) => getAdminEditableOrder(params.id),
});
export const POST = createReadOnlyPostRoute({
  auth: { permissions: [CustomPermission.ORDER_EDIT, AppPermission.ORDER.READ_ONE], permissionMode: "all" },
  params: MongoIdParamsDto, body: AdminEditPreviewDto, successStatus: 200,
  handler: async ({ params, body, user }) => previewAdminOrderEdit(params.id, body, new Date(), user._id.toString()),
});
export const PUT = createPutRoute({
  auth: { permissions: [CustomPermission.ORDER_EDIT, AppPermission.ORDER.READ_ONE], permissionMode: "all" },
  params: MongoIdParamsDto, body: AdminEditSaveDto,
  handler: async ({ params, body, user, request }) => runIdempotentMutation({
    route: "PUT /api/admin/orders/:id/admin-edit", actorId: user._id.toString(), request,
    fingerprint: { params, body }, mutation: () => saveAdminOrderEdit(params.id, body, user._id.toString(), new Date()),
  }),
});

import { createPostRoute } from "../../../../../server/core/route-factories";
import { orderItemMediaSpec } from "../../../../../server/admin/media/media-targets";
import { uploadPublicImage } from "../../../../../server/admin/media/upload-public-image";
import { AppPermission, CustomPermission } from "../../../../../common/authorization/authorization-registry";

/**
 * POST — upload one PUBLIC image for a custom order item, answer the stored `ImageAsset`. Multipart, field `file`.
 * Held by exactly the permissions of the Admin Order Editor, the only place that uses it: staff who edit orders need no
 * catalog permission. Nothing is written to the order here; the editor sends the asset with its own save, and an upload
 * never saved is swept like any other.
 */
export const POST = createPostRoute({
  auth: { permissions: [CustomPermission.ORDER_EDIT, AppPermission.ORDER.READ_ONE], permissionMode: "all" },
  successStatus: 201,
  handler: async ({ request }) => uploadPublicImage(request, orderItemMediaSpec),
});

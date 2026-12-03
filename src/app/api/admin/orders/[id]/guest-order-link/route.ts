import { AppPermission } from "src/common/authorization/authorization-registry";
import { getGuestOrderLink } from "src/server/admin/orders/get-guest-order-link";
import { MongoIdParamsDto } from "src/server/catalog/dto/mongo-id-params.dto";
import { createGetRoute } from "src/server/core/route-factories";

const get = createGetRoute({
  auth: { permissions: [AppPermission.ORDER.READ_ONE] },
  params: MongoIdParamsDto,
  handler: async ({ params }) => ({ url: await getGuestOrderLink(params.id) }),
});

export async function GET(...args: Parameters<typeof get>) {
  const response = await get(...args);
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

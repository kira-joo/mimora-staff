import { createGetRoute } from "../../../../../../server/core/route-factories";
import { MongoIdParamsDto } from "../../../../../../server/catalog/dto/mongo-id-params.dto";
import { orderRepository } from "../../../../../../server/core/repositories";
import { buildShipmentResponse } from "../../../../../../server/fulfilment/tracking/shipment-tracking";
import { AppPermission } from "../../../../../../common/authorization/authorization-registry";

/**
 * The order's shipment progress as the carrier reports it (lazily refreshed when stale). Guarded by the permission
 * that guards the order detail it sits beside. A provider failure is a 200 with `availability: "unavailable"`.
 */
export const GET = createGetRoute({
  auth: { permissions: [AppPermission.ORDER.READ_ONE] },
  params: MongoIdParamsDto,
  handler: async ({ params }) => {
    const order = await orderRepository.findOne({ where: { _id: params.id } });
    return buildShipmentResponse(order);
  },
});

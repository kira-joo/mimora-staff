import { createPostRoute } from "../../../../../../../server/core/route-factories";
import { MongoIdParamsDto } from "../../../../../../../server/catalog/dto/mongo-id-params.dto";
import { orderRepository } from "../../../../../../../server/core/repositories";
import { buildShipmentResponse } from "../../../../../../../server/fulfilment/tracking/shipment-tracking";
import { CustomPermission } from "../../../../../../../common/authorization/authorization-registry";

/** Staff-forced refresh from the carrier, bypassing freshness; throttled to one per shipment per minute (429). */
export const POST = createPostRoute({
  auth: { permissions: [CustomPermission.ORDER_TRANSITION] },
  params: MongoIdParamsDto,
  successStatus: 200,
  handler: async ({ params }) => {
    const order = await orderRepository.findOne({ where: { _id: params.id } });
    return buildShipmentResponse(order, { refresh: true });
  },
});

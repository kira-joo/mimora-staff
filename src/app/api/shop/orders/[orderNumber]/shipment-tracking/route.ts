import { createGetRoute } from "src/server/core/route-factories";
import { OrderNumberParamsDto } from "src/server/shop/dto/order-number-params.dto";
import { resolveOrderAccess } from "src/server/shop/order/order-access";
import { buildShipmentResponse } from "src/server/fulfilment/tracking/shipment-tracking";

/**
 * GET /api/shop/orders/[orderNumber]/shipment-tracking — the order's shipment progress.
 *
 * Same access as the order detail: `resolveOrderAccess` (the owning customer's session, or a guest's
 * `x-order-access-token`); anything else is the same 404 as a missing order. There is no lookup by tracking number
 * alone. A provider failure is a 200 with `availability: "unavailable"`, never a 5xx.
 */
export const GET = createGetRoute({
  auth: false,
  params: OrderNumberParamsDto,
  handler: async ({ request, params }) => {
    const { order } = await resolveOrderAccess(request, params.orderNumber);
    return buildShipmentResponse(order);
  },
});

export const dynamic = "force-dynamic";

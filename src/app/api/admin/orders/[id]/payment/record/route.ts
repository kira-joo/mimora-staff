import { createPutRoute } from "../../../../../../../server/core/route-factories";
import { MongoIdParamsDto } from "../../../../../../../server/catalog/dto/mongo-id-params.dto";
import { RecordPaymentDto } from "../../../../../../../server/admin/dto/record-payment.dto";
import { recordPayment } from "../../../../../../../server/admin/payments/record-payment";
import { CustomPermission } from "../../../../../../../common/authorization/authorization-registry";
import { runIdempotentMutation } from "../../../../../../../server/core/idempotency/run-idempotent-mutation";

const ROUTE = "PUT /api/admin/orders/:id/payment/record";

/** Same permission as verifying a receipt: both are staff saying the money arrived. */
export const PUT = createPutRoute({
  auth: { permissions: [CustomPermission.PAYMENT_VERIFY] },
  params: MongoIdParamsDto,
  body: RecordPaymentDto,
  handler: async ({ request, params, body, user }) =>
    runIdempotentMutation({
      route: ROUTE,
      actorId: user._id,
      request,
      fingerprint: { id: params.id, method: body.method, amount: body.amount, ...(body.note ? { note: body.note } : {}) },
      mutation: () => recordPayment({ orderId: params.id, staffId: user._id, method: body.method, amount: body.amount, note: body.note, now: new Date() }),
    }),
});

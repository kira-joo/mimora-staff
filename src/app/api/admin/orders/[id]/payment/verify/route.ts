import { createPutRoute } from "../../../../../../../server/core/route-factories";
import { MongoIdParamsDto } from "../../../../../../../server/catalog/dto/mongo-id-params.dto";
import { VerifyPaymentDto } from "../../../../../../../server/admin/dto/verify-payment.dto";
import { verifyPayment } from "../../../../../../../server/admin/payments/verify-payment";
import { CustomPermission } from "../../../../../../../common/authorization/authorization-registry";
import { runIdempotentMutation } from "../../../../../../../server/core/idempotency/run-idempotent-mutation";

const ROUTE = "PUT /api/admin/orders/:id/payment/verify";

export const PUT = createPutRoute({
  auth: { permissions: [CustomPermission.PAYMENT_VERIFY] },
  params: MongoIdParamsDto,
  body: VerifyPaymentDto,
  handler: async ({ request, params, body, user }) =>
    runIdempotentMutation({
      route: ROUTE,
      actorId: user._id,
      request,
      // proofId and amount are part of the request's identity: the same key with another amount is a different verification.
      fingerprint: { id: params.id, ...(body.proofId ? { proofId: body.proofId } : {}), ...(body.amount ? { amount: body.amount } : {}) },
      mutation: () => verifyPayment({ orderId: params.id, staffId: user._id, proofId: body.proofId, amount: body.amount, now: new Date() }),
    }),
});

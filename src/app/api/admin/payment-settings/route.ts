import { ValidationFailedError } from "@kira-joo/backend-toolkit-core";
import { createGetRoute, createPutRoute } from "../../../../server/core/route-factories";
import { UpdatePaymentSettingsDto } from "../../../../server/admin/dto/update-payment-settings.dto";
import { getSingletonSettings, upsertSingletonSettings } from "../../../../server/admin/settings/singleton-settings";
import { paymentSettingsRepository } from "../../../../server/core/repositories";
import { validatePaymentMethodsForSave } from "../../../../server/engines/payment-policy/checkout-method";
import { AppPermission } from "../../../../common/authorization/authorization-registry";

export const GET = createGetRoute({
  auth: { permissions: [AppPermission.PAYMENT_SETTINGS.READ] },
  handler: async () => {
    const settings = await getSingletonSettings(paymentSettingsRepository);
    return settings;
  },
});

export const PUT = createPutRoute({
  auth: { permissions: [AppPermission.PAYMENT_SETTINGS.UPDATE] },
  body: UpdatePaymentSettingsDto,
  revalidateTags: ["PAYMENT_SETTINGS"],
  handler: async ({ body }) => {
    // A row with no `enabled` is OFF — never the schema's default of true, which only an old document may rely on.
    const methods = body.methods.map((row) => ({ ...row, enabled: row.enabled ?? false }));
    // Backend-enforced: an enabled method must be one the payment policy accepts, require proof, and say where to pay.
    const violations = validatePaymentMethodsForSave(methods);
    if (violations.length > 0) throw new ValidationFailedError(violations);

    const settings = await upsertSingletonSettings(paymentSettingsRepository, { methods });
    return settings;
  },
});

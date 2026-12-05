import { ACCEPTED_PAYMENT_METHODS } from "./payment-policy";

/** The fields of a `PaymentSettings.methods[]` row the checkout rule reads. */
export interface CheckoutMethodConfig {
  method: string;
  enabled?: boolean;
  requiresProof?: boolean;
  requiresProviderIntegration?: boolean;
}

/**
 * THE rule for "can a customer place a NEW order with this payment method". One predicate, three callers: the
 * storefront's payment-methods listing (what checkout offers), order placement (what it accepts) and the placement
 * engine (what it will persist) — so the list a customer sees can never include a method placement would refuse.
 *
 * A method qualifies only when it is one of the accepted methods, is switched on, requires a staff-verified proof
 * (a method that needs no proof would create an order nobody ever verifies) and does not route through a provider
 * integration (none exists). COD fails the first test whatever its row says.
 */
export function isCheckoutMethod(config: CheckoutMethodConfig): boolean {
  return (
    (ACCEPTED_PAYMENT_METHODS as readonly string[]).includes(config.method) &&
    config.enabled === true &&
    config.requiresProof === true &&
    config.requiresProviderIntegration !== true
  );
}

export interface PaymentMethodRowForSave extends CheckoutMethodConfig {
  destination?: { number?: string; handle?: string; accountName?: string };
}

export interface PaymentMethodsViolation {
  field: string;
  messages: string[];
}

/**
 * The invariants `PUT /api/admin/payment-settings` enforces on every save. A DISABLED row may be anything (legacy COD
 * is kept, and preserved, as history); an ENABLED row must be a method the policy accepts, must require proof, must
 * not need a provider, and must tell the customer where to transfer (a number or a handle) — otherwise checkout
 * would offer a method the customer cannot act on.
 */
export function validatePaymentMethodsForSave(methods: readonly PaymentMethodRowForSave[]): PaymentMethodsViolation[] {
  const violations: PaymentMethodsViolation[] = [];
  methods.forEach((row, index) => {
    if (row.enabled !== true) return;
    if (!(ACCEPTED_PAYMENT_METHODS as readonly string[]).includes(row.method)) {
      violations.push({ field: `methods.${index}.enabled`, messages: [`${row.method} cannot be enabled — customers can only pay by ${ACCEPTED_PAYMENT_METHODS.join(" or ")}.`] });
    }
    if (row.requiresProof !== true) {
      violations.push({ field: `methods.${index}.requiresProof`, messages: ["An enabled payment method must require a payment proof."] });
    }
    if (row.requiresProviderIntegration === true) {
      violations.push({ field: `methods.${index}.requiresProviderIntegration`, messages: ["Provider-integrated payment methods are not supported."] });
    }
    if (!row.destination?.number?.trim() && !row.destination?.handle?.trim()) {
      violations.push({ field: `methods.${index}.destination`, messages: ["An enabled payment method needs a destination number or handle so customers know where to transfer."] });
    }
  });
  return violations;
}

/**
 * A payment staff record themselves, without a receipt from the customer: cash in hand, or money they saw arrive.
 * Pure data shared by the DTO, the service and the console, so the choices staff see are the ones the API accepts.
 *
 * This says how money was RECEIVED, never what a customer may choose at checkout (`ACCEPTED_PAYMENT_METHODS`): cash is
 * recordable here and still not offered on the storefront.
 */
export const MANUAL_PAYMENT_METHODS = ["CASH", "INSTAPAY", "VODAFONE_CASH", "BANK_TRANSFER", "CARD", "OTHER"] as const;
export type ManualPaymentMethod = (typeof MANUAL_PAYMENT_METHODS)[number];

export const MANUAL_PAYMENT_NOTE_MAX = 300;

/** "Other" says nothing by itself, so it must be explained; every named method may stand alone. */
export function manualPaymentNoteRequired(method: string): boolean {
  return method === "OTHER";
}

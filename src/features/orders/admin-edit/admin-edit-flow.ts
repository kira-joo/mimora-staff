import { getApiErrorStatusCode, isApiError } from "@kira-joo/frontend-toolkit-core";
import type { AdminEditQuote, AdminEditResult, AdminOrderDraft, PreviewAdminEditBody, SaveAdminEditBody } from "src/api/order-admin-edit.endpoints";
import type { FieldErrors } from "./admin-edit-model";

/*
 * What happens when a preview or a save is refused. The transport (`requester`) is injected, so the three things the
 * console must get right — the request that is sent, the Idempotency-Key it carries, and how each refusal is read —
 * are tested without a browser or a network.
 */

export type EditFailureKind =
  /** 409 "This order changed…": someone else saved first. The draft is built on an old revision — reload. */
  | "stale"
  /** 409 "Preview again…": the draft no longer matches the quote that was reviewed — preview again. */
  | "digest"
  /** Any other 409: insufficient stock, unknown variant or promotion code, an invalid mode change. The message says which. */
  | "conflict"
  /** 400/422: a field the server refused. */
  | "validation"
  | "forbidden"
  | "network"
  | "other";

export interface EditFailure {
  kind: EditFailureKind;
  message: string;
  /** Server messages by form field path (`lines.0.quantity`); anything that maps to no field stays in `message`. */
  fieldErrors: FieldErrors;
}

export type PreviewOutcome = { ok: true; quote: AdminEditQuote } | { ok: false; failure: EditFailure };
export type SaveOutcome = { ok: true; result: AdminEditResult } | { ok: false; failure: EditFailure };

const STALE = /this order (has )?changed|changed since|reload/i;
const DIGEST = /preview again|review again|digest|quote/i;

/**
 * The server names a field by its place in the request (`draft.fulfilment.address.city`); the form names it by what
 * the person sees (`address.city`). One mapping, so a server refusal lands on the input that caused it.
 */
export function fieldPath(serverField: string): string {
  const path = serverField.replace(/^(body\.)?(draft\.)?/, "");
  return path
    .replace(/^fulfilment\.address\./, "address.")
    .replace(/^fulfilment\.shippingFeeOverride$/, "shippingFee")
    .replace(/^fulfilment\.(zoneId|customZone|pickupLocationId|deliveryInstructions)$/, "$1")
    .replace(/^giftWrap\.unitFeeOverride$/, "giftWrap.unitFee");
}

export function classifyEditFailure(error: unknown): EditFailure {
  const status = getApiErrorStatusCode(error);
  const message = isApiError(error) && error.message ? error.message : error instanceof Error && error.message ? error.message : "";
  if (status === 409) {
    const kind: EditFailureKind = DIGEST.test(message) ? "digest" : STALE.test(message) ? "stale" : "conflict";
    return { kind, message: message || "The order could not be updated.", fieldErrors: {} };
  }
  if (status === 400 || status === 422) {
    const fieldErrors: FieldErrors = {};
    if (isApiError(error)) {
      for (const entry of error.validationErrors ?? []) {
        const first = entry.messages?.[0] ?? entry.message;
        if (entry.field && first) fieldErrors[fieldPath(entry.field)] ??= first;
      }
    }
    const count = Object.keys(fieldErrors).length;
    return {
      kind: "validation",
      message: count > 0 ? `Some details need attention (${count}). They are marked below.` : message || "The changes were not accepted.",
      fieldErrors,
    };
  }
  if (status === 403) return { kind: "forbidden", message: "Your role does not allow editing orders.", fieldErrors: {} };
  if (status === undefined) return { kind: "network", message: "Could not reach the server. Check your connection and try again — nothing was saved.", fieldErrors: {} };
  return { kind: "other", message: message || "Something went wrong. Try again.", fieldErrors: {} };
}

export interface EditTransport {
  preview(body: PreviewAdminEditBody): Promise<AdminEditQuote>;
  save(body: SaveAdminEditBody, headers: Record<string, string>): Promise<AdminEditResult>;
}

export async function runPreview(transport: EditTransport, input: { revision: string; draft: AdminOrderDraft }): Promise<PreviewOutcome> {
  try {
    return { ok: true, quote: await transport.preview({ revision: input.revision, draft: input.draft }) };
  } catch (error) {
    return { ok: false, failure: classifyEditFailure(error) };
  }
}

/** Saving always carries the revision the draft was built on and the digest of the quote staff reviewed. */
export async function runSave(
  transport: EditTransport,
  input: { revision: string; draft: AdminOrderDraft; quote: Pick<AdminEditQuote, "digest">; reason?: string; idempotencyKey: string }
): Promise<SaveOutcome> {
  const body: SaveAdminEditBody = {
    revision: input.revision,
    draft: input.draft,
    quoteDigest: input.quote.digest,
    ...(input.reason ? { reason: input.reason } : {}),
  };
  try {
    return { ok: true, result: await transport.save(body, { "Idempotency-Key": input.idempotencyKey }) };
  } catch (error) {
    return { ok: false, failure: classifyEditFailure(error) };
  }
}

/** The toast after a save: honest about stock when the status holds none, and about money in every case. */
export function savedMessage(orderNumber: string, stockAdjusts: boolean): string {
  return stockAdjusts ? `Order ${orderNumber} updated.` : `Order ${orderNumber} updated — stock was not adjusted.`;
}

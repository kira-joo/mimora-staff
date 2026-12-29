"use client";

import { requester, useRequesterQuery } from "@kira-joo/frontend-toolkit-core";
import { CustomButton, PageShell, QueryState, toast } from "@kira-joo/frontend-toolkit-tailwind/primitives";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Info } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  getAdminEditableOrderEndpoint, previewAdminEditEndpoint, saveAdminEditEndpoint, type AdminEditQuote, type AdminEditableOrder,
} from "src/api/order-admin-edit.endpoints";
import { useActionKeys } from "src/common/feedback/idempotency-key";
import { CustomPermission } from "src/common/authorization/authorization-registry";
import { AppRoute } from "src/common/routes/app-route";
import { usePermission } from "src/features/auth/use-permission";
import { RecordPaymentButton, type RecordableOrder } from "src/features/payments/record-payment-button";
import { OrderStatusSignal, PaymentStatusSignal } from "src/features/status/status-signal";
import { ORDER_STATUS } from "src/features/status/status-vocabulary";
import type { PaymentStatus } from "src/api/orders.endpoints";
import { canRecordPayment } from "src/server/engines/order-state/order-state-machine";
import { runPreview, runSave, savedMessage, type EditFailure, type EditTransport } from "./admin-edit-flow";
import { editorDraftFromEditable, isDirty, reasonOf, toRequestDraft, validateDraft, type EditorDraft, type FieldErrors } from "./admin-edit-model";
import { ContactSection, DiscountSection, FulfilmentSection, GiftWrapSection, MessagesSection, ReasonSection } from "./details-sections";
import { EditSummary } from "./edit-summary";
import { ItemsSection } from "./items-section";

/** Real HTTP; the flow module only sees this seam, which is why its behaviour is tested with a fake. */
const transportFor = (orderId: string): EditTransport => ({
  preview: (body) => requester(previewAdminEditEndpoint, { params: { id: orderId }, body }),
  save: (body, headers) => requester(saveAdminEditEndpoint, { params: { id: orderId }, body, headers }),
});

/**
 * The Admin Order Editor page: management mode — completeness and confidence before saving. Edit the draft, choose
 * Review changes (the server prices the draft and says what would move), then Save. The saved numbers are the
 * reviewed numbers or the save is refused.
 */
export function AdminOrderEditorView({ id }: { id: string }) {
  // The editable order is a snapshot with a revision: refetching it behind the form (focus, reconnect) would swap the
  // ground under unsaved work, so it only reloads when staff ask to (a stale-revision conflict).
  const query = useRequesterQuery({
    endpoint: getAdminEditableOrderEndpoint,
    options: { params: { id } },
    queryOptions: { refetchOnWindowFocus: false, refetchOnReconnect: false, staleTime: Infinity, gcTime: 0 },
  });
  const [generation, setGeneration] = useState(0);
  return (
    <QueryState query={query} entityName="order" backRoute={{ path: AppRoute.ORDER(id), label: "Order" }}>
      {(editable) => (
        <AdminOrderEditor
          key={generation}
          editable={editable}
          onReload={async () => {
            await query.refetch();
            setGeneration((value) => value + 1);
          }}
        />
      )}
    </QueryState>
  );
}

type Busy = "preview" | "save" | undefined;
interface ReviewedQuote { value: AdminEditQuote; requestJson: string }

export function AdminOrderEditor({ editable, onReload }: { editable: AdminEditableOrder; onReload: () => Promise<void> }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const keys = useActionKeys();
  const [base] = useState(editable);
  const [initial] = useState(() => editorDraftFromEditable(base));
  const [draft, setDraft] = useState<EditorDraft>(initial);
  const [quote, setQuote] = useState<ReviewedQuote>();
  const [busy, setBusy] = useState<Busy>();
  const [failure, setFailure] = useState<EditFailure>();
  const [notice, setNotice] = useState<string>();
  const [serverErrors, setServerErrors] = useState<FieldErrors>({});
  const [attempted, setAttempted] = useState(false);
  const saved = useRef(false);

  const { options } = base;
  const request = useMemo(() => toRequestDraft(draft, options), [draft, options]);
  const requestJson = useMemo(() => JSON.stringify(request), [request]);
  const clientErrors = useMemo(() => validateDraft(draft, options), [draft, options]);
  const errors: FieldErrors = attempted ? { ...clientErrors, ...serverErrors } : serverErrors;
  const dirty = isDirty(initial, draft, options);
  const outdated = quote !== undefined && quote.requestJson !== requestJson;
  const stale = failure?.kind === "stale";
  const locked = busy !== undefined;
  const statusLabel = ORDER_STATUS[base.status]?.label ?? base.status;

  // Unsaved work is the only thing here that cannot be recovered, so leaving the page asks first.
  useEffect(() => {
    if (!dirty) return;
    const guard = (event: BeforeUnloadEvent) => {
      if (saved.current) return;
      event.preventDefault();
    };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [dirty]);

  function update(change: (current: EditorDraft) => EditorDraft) {
    setDraft(change);
    setServerErrors({});
    setNotice(undefined);
    if (failure && failure.kind !== "stale") setFailure(undefined);
  }

  function focusFirstProblem() {
    setTimeout(() => {
      const field = document.querySelector<HTMLElement>('form[aria-label="Edit order"] [aria-invalid="true"]');
      if (field) field.focus();
      else document.getElementById("items")?.scrollIntoView({ block: "start" });
    }, 0);
  }

  async function review(afterDigestConflict = false) {
    setAttempted(true);
    const problems = Object.keys(clientErrors).length;
    if (problems > 0) {
      setFailure({ kind: "validation", message: `Some details need attention (${problems}). They are marked below.`, fieldErrors: clientErrors });
      focusFirstProblem();
      return;
    }
    setBusy("preview");
    setFailure(undefined);
    const outcome = await runPreview(transportFor(base.orderId), { revision: base.revision, draft: request });
    setBusy(undefined);
    if (!outcome.ok) {
      setFailure(outcome.failure);
      setServerErrors(outcome.failure.fieldErrors);
      if (outcome.failure.kind === "validation") focusFirstProblem();
      return;
    }
    setQuote({ value: outcome.quote, requestJson });
    setNotice(afterDigestConflict ? "The totals changed since you last reviewed (for example a price or stock moved). Check the updated summary, then save." : undefined);
  }

  async function save() {
    if (!quote || outdated) return;
    setBusy("save");
    setFailure(undefined);
    const reason = reasonOf(draft);
    // One key per distinct request, reused if the same save is retried after a lost response; a different draft or reason is a new action.
    const scope = `admin-edit:${base.orderId}:${base.revision}:${quote.value.digest}:${reason ?? ""}:${quote.requestJson}`;
    const outcome = await runSave(transportFor(base.orderId), { revision: base.revision, draft: request, quote: quote.value, reason, idempotencyKey: keys.headers(scope)["Idempotency-Key"] });
    setBusy(undefined);
    if (!outcome.ok) {
      const { failure: refused } = outcome;
      if (refused.kind === "digest") {
        // Something the quote depended on moved: show the fresh numbers rather than ask staff to work out what happened.
        setQuote(undefined);
        await review(true);
        return;
      }
      setFailure(refused);
      setServerErrors(refused.fieldErrors);
      if (refused.kind === "validation") focusFirstProblem();
      return;
    }
    keys.release(scope);
    saved.current = true;
    toast.success(savedMessage(base.orderNumber, base.stockAdjusts));
    void queryClient.invalidateQueries();
    router.push(AppRoute.ORDER(base.orderId));
  }

  const warningBanner = failure ? <FailureBanner failure={failure} onReload={onReload} onReview={() => review(true)} busy={locked} /> : null;

  return (
    <PageShell
      title={<span>Edit order <span className="st-figure font-semibold">{base.orderNumber}</span></span>}
      description="Review the server-calculated totals before saving. Nothing changes until you save."
      backRoute={{ path: AppRoute.ORDER(base.orderId), label: "Order" }}
    >
      <div className="mb-5 flex flex-wrap items-center gap-x-6 gap-y-2 border border-[var(--st-line)] bg-[var(--st-surface)] px-5 py-3">
        <span className="flex flex-col"><span className="text-[13px] text-[var(--st-ink-muted)]">Order status</span><OrderStatusSignal status={base.status} /></span>
        <span className="flex flex-col"><span className="text-[13px] text-[var(--st-ink-muted)]">Payment</span><PaymentStatusSignal status={base.paymentStatus as PaymentStatus} /></span>
        <EditorPayment editable={base} dirty={dirty} disabled={locked || stale} onRecorded={async () => {
          // The order moved, so this form's revision is spent: mark every cached view stale and start again from the fresh order.
          void queryClient.invalidateQueries({ refetchType: "none" });
          await onReload();
        }} />
      </div>

      {!base.stockAdjusts ? (
        <p role="note" className="mb-5 flex gap-2 border border-[var(--st-line-strong)] bg-[var(--st-canvas)] p-3" data-testid="status-note">
          <Info aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          <span>
            This order is <strong>{statusLabel}</strong>. You can still correct it: stock will not be adjusted, no money is charged or refunded, and its status, tracking and dates stay as they are.
          </span>
        </p>
      ) : null}

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_380px]">
        <form
          className="flex min-w-0 flex-col gap-5"
          aria-label="Edit order"
          noValidate
          // Enter inside a field must not review by accident (the product search owns Enter); Review changes is the explicit step.
          onSubmit={(event) => event.preventDefault()}
        >
          <ItemsSection draft={draft} update={update} errors={errors} disabled={locked || stale} locale={base.locale} />
          <GiftWrapSection draft={draft} update={update} errors={errors} disabled={locked || stale} options={options} hadGiftWrap={Boolean(base.current.giftWrap)} />
          <ContactSection draft={draft} update={update} errors={errors} disabled={locked || stale} />
          <FulfilmentSection draft={draft} update={update} errors={errors} disabled={locked || stale} options={options} modeChangeAllowed={base.modeChangeAllowed} />
          <DiscountSection draft={draft} update={update} errors={errors} disabled={locked || stale} currentDiscount={currentDiscountNote(base)} />
          <MessagesSection draft={draft} update={update} errors={errors} disabled={locked || stale} />
          <ReasonSection draft={draft} update={update} errors={errors} disabled={locked || stale} />
        </form>

        <aside aria-label="Review and save" className="flex min-w-0 flex-col gap-3 lg:sticky lg:top-4 lg:max-h-[calc(100vh-2rem)] lg:overflow-y-auto">
          {warningBanner}
          {notice ? (
            <p role="status" className="flex gap-2 border border-[var(--st-status-pending)] bg-[var(--st-surface)] p-3 text-[var(--st-status-pending)]">
              <AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
              <span>{notice}</span>
            </p>
          ) : null}
          <EditSummary
            editable={base}
            quote={quote?.value}
            outdated={outdated}
            actions={
              <>
                <CustomButton onClick={() => void review()} loading={busy === "preview"} disabled={locked || stale || !dirty} variant={quote && !outdated ? "outline" : "default"} className="min-h-11">
                  {quote && !outdated ? "Review again" : "Review changes"}
                </CustomButton>
                <CustomButton onClick={() => void save()} loading={busy === "save"} disabled={locked || stale || !quote || outdated} className="min-h-11">
                  Save changes
                </CustomButton>
                <CustomButton variant="ghost" onClick={() => router.push(AppRoute.ORDER(base.orderId))} disabled={locked} className="min-h-11">
                  Cancel
                </CustomButton>
                {!dirty ? <p className="text-[13px] text-[var(--st-ink-muted)]">No changes yet.</p> : null}
              </>
            }
          />
        </aside>
      </div>
    </PageShell>
  );
}

/**
 * Recording a payment from the editor. It is its own action, saved at once and never part of the draft — and it changes
 * the order's version, which would refuse the draft's save. So it waits until there are no unsaved changes.
 */
function EditorPayment({ editable, dirty, disabled, onRecorded }: { editable: AdminEditableOrder; dirty: boolean; disabled: boolean; onRecorded: () => Promise<void> }) {
  const can = usePermission();
  const order: RecordableOrder = {
    orderId: editable.orderId,
    orderNumber: editable.orderNumber,
    status: editable.status,
    paymentStatus: editable.paymentStatus as PaymentStatus,
    policy: Boolean(editable.policy),
    total: editable.current.total,
    unpaid: editable.payment?.remainingBalance ?? editable.current.total,
  };
  if (!can(CustomPermission.PAYMENT_VERIFY)) return null;
  if (order.paymentStatus === "SUBMITTED") {
    return <p className="text-[13px] text-[var(--st-ink-muted)]">A receipt is waiting for review — verify or reject it on the order page.</p>;
  }
  if (!canRecordPayment(order)) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1" data-testid="editor-payment">
      <RecordPaymentButton order={order} onRecorded={onRecorded} disabled={disabled || dirty} />
      {dirty ? <p className="text-[13px] text-[var(--st-ink-muted)]">Save or cancel your changes first, then record the payment.</p> : null}
    </div>
  );
}

function currentDiscountNote(order: AdminEditableOrder): string {
  const source = order.current.discountSource;
  if (source.kind === "PROMOTION") return `Currently: promotion ${source.code}.`;
  if (source.kind === "MANUAL") return `Currently: a manual discount${source.reason ? ` (${source.reason})` : ""}.`;
  return "Currently: no discount.";
}

function FailureBanner({ failure, onReload, onReview, busy }: { failure: EditFailure; onReload: () => Promise<void>; onReview: () => void; busy: boolean }) {
  const [reloading, setReloading] = useState(false);
  return (
    <div role="alert" className="flex flex-col gap-2 border border-[var(--st-status-danger)] bg-[var(--st-status-danger-soft)] p-3" data-testid="failure-banner" data-kind={failure.kind}>
      <p className="flex gap-2 font-medium text-[var(--st-status-danger)]">
        <AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
        <span dir="auto" className="break-words">{failure.message}</span>
      </p>
      {failure.kind === "stale" ? (
        <>
          <p>Someone saved this order while you were editing. Reload it to see the latest version — your unsaved edits here will be discarded.</p>
          <CustomButton
            variant="outline" className="min-h-11 self-start" loading={reloading}
            onClick={async () => {
              setReloading(true);
              try { await onReload(); } finally { setReloading(false); }
            }}
          >
            Reload the order
          </CustomButton>
        </>
      ) : null}
      {failure.kind === "digest" ? (
        <CustomButton variant="outline" className="min-h-11 self-start" onClick={onReview} disabled={busy}>Review changes again</CustomButton>
      ) : null}
    </div>
  );
}

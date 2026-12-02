"use client";

import { CheckCircle2, CircleDot, CircleHelp, Clock, PackageCheck, Truck, type LucideIcon } from "lucide-react";
import type { ShipmentStatus, ShipmentTrackingView, TrackingEvent } from "src/api/orders.endpoints";
import { TONE_VAR } from "src/features/status/status-vocabulary";

/** The shared status vocabulary (same wording as the storefront): icon + text, never colour alone. */
const SHIPMENT_STATUS: Record<ShipmentStatus, { label: string; icon: LucideIcon; tone: keyof typeof TONE_VAR }> = {
  pending: { label: "Awaiting carrier scan", icon: Clock, tone: "pending" },
  in_transit: { label: "In transit", icon: Truck, tone: "transit" },
  delivered: { label: "Delivered", icon: PackageCheck, tone: "done" },
  unknown: { label: "Status unavailable", icon: CircleHelp, tone: "neutral" },
};

export function ShipmentStatusSignal({ status }: { status: ShipmentStatus }) {
  const spec = SHIPMENT_STATUS[status] ?? SHIPMENT_STATUS.unknown;
  const Icon = spec.icon;
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap font-medium" style={{ color: TONE_VAR[spec.tone] }}>
      <Icon aria-hidden="true" className="size-4 shrink-0" strokeWidth={2.25} />
      <span>
        <span className="sr-only">Shipment status: </span>
        {spec.label}
      </span>
    </span>
  );
}

function EventRow({ event, delivered }: { event: TrackingEvent; delivered: boolean }) {
  const place = [event.city, event.location].filter(Boolean).join(" · ");
  const Icon = event.isCurrent ? (delivered ? PackageCheck : CircleDot) : CheckCircle2;
  const tone = event.isCurrent ? (delivered ? TONE_VAR.done : TONE_VAR.transit) : "var(--st-ink-muted)";
  return (
    <li className="grid grid-cols-[20px_minmax(0,1fr)] gap-3" aria-current={event.isCurrent ? "step" : undefined}>
      <Icon aria-hidden="true" className="mt-0.5 size-5" style={{ color: tone }} />
      <div className="min-w-0 pb-1">
        {event.stage && event.stage !== event.description ? (
          <p dir="auto" className="break-words text-[12px] font-medium uppercase tracking-[0.04em] text-[var(--st-ink-muted)]">
            {event.stage}
          </p>
        ) : null}
        <p dir="auto" className={`break-words ${event.isCurrent ? "font-semibold" : ""}`}>
          {event.description}
          {event.isCurrent ? <span className="sr-only"> (current step)</span> : null}
        </p>
        {event.date || event.time ? (
          <p dir="auto" className="break-words text-[13px] text-[var(--st-ink-muted)]">
            {[event.date, event.time].filter(Boolean).join(" · ")}
          </p>
        ) : null}
        {place || event.country ? (
          <p dir="auto" className="break-words text-[13px] text-[var(--st-ink-muted)]">
            {[place, event.country].filter(Boolean).join(", ")}
          </p>
        ) : null}
      </div>
    </li>
  );
}

/** The carrier-reported progress: current status, then every step, oldest first. States for stale / unavailable / not found. */
export function ShipmentProgress({ view, formatDateTime }: { view: ShipmentTrackingView; formatDateTime: (iso: string) => string }) {
  if (view.availability === "unavailable") {
    return (
      <p role="status" className="text-[var(--st-ink-muted)]">
        The carrier&apos;s live status is unavailable right now. Use the carrier&apos;s tracking page instead.
      </p>
    );
  }
  if (view.availability === "not_found") {
    return (
      <p role="status" className="text-[var(--st-ink-muted)]">
        The carrier does not recognise this tracking number. Check it for typos and correct it if needed.
        {view.fetchedAt ? <span className="block text-[13px]">Checked {formatDateTime(view.fetchedAt)}</span> : null}
      </p>
    );
  }
  const delivered = view.status === "delivered";
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <ShipmentStatusSignal status={view.status} />
        {view.currentDescription ? (
          <span dir="auto" className="min-w-0 break-words text-[var(--st-ink-muted)]">
            {view.currentDescription}
          </span>
        ) : null}
      </div>
      {view.stale ? (
        <p role="status" className="text-[13px] text-[var(--st-status-pending)]">
          The carrier could not be reached, so this is the last known status{view.fetchedAt ? ` (${formatDateTime(view.fetchedAt)})` : ""}.
        </p>
      ) : view.fetchedAt ? (
        <p className="text-[13px] text-[var(--st-ink-muted)]">Updated {formatDateTime(view.fetchedAt)}</p>
      ) : null}
      {view.events.length > 0 ? (
        <ol className="flex flex-col gap-3 border-t border-[var(--st-line)] pt-3" aria-label="Shipment history, oldest first">
          {view.events.map((event, index) => (
            <EventRow key={`${event.step ?? "x"}-${index}`} event={event} delivered={delivered} />
          ))}
        </ol>
      ) : (
        <p className="text-[var(--st-ink-muted)]">No scans yet.</p>
      )}
    </div>
  );
}

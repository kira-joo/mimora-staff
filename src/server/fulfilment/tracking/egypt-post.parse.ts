import { normalizeTrackingBarcode } from "./tracking-barcode";
import type { NormalizedTracking, ProviderOutcome, TrackingEvent } from "./tracking.types";

/**
 * Pure parsing of Egypt Post's `GetShipmentDetails` JSON into the normalized model. Defensive on purpose: every field
 * may be null, missing, a number or a string, and nothing here throws. Arabic text is preserved verbatim (trimmed);
 * numeric fields are never interpreted as codes.
 *
 * Observed shape (real delivered parcel): `{ success, errorMessages[], data: { barcode, case, data: [step…] } }`, a step
 * being `{ status: <step number>, date: "02 ديسمبر 2026", time: "08:09 صباحاً", country, city, location,
 * itemStatus: <event text>, mainStatus: <stage text>, isCurrent, isFinished }`.
 */

/** The provider's own wording for a delivered parcel. ASSUMPTION to confirm against more samples: matched on text, not on a code. */
export const DELIVERED_STAGE = "تم التسليم";
export const DELIVERED_DESCRIPTION = "تم تسليم الشحنة";

const MONTHS: Record<string, number> = {
  يناير: 1, فبراير: 2, مارس: 3, ابريل: 4, أبريل: 4, إبريل: 4, مايو: 5, يونيو: 6, يوليو: 7, اغسطس: 8, أغسطس: 8, سبتمبر: 9, اكتوبر: 10, أكتوبر: 10, نوفمبر: 11, ديسمبر: 12,
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6, july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
};

/** Trimmed string, or null when absent/blank. Numbers are stringified; anything else is dropped. */
export function cleanText(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function cleanStep(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && /^\d{1,6}$/.test(value.trim())) return Number(value.trim());
  return null;
}

const toLatinDigits = (text: string) => text.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
/** Drops Arabic diacritics (tanween etc.) so "صباحاً" and "صباحا" compare equal. */
const stripMarks = (text: string) => text.replace(/[ً-ٰٟ]/g, "");

/**
 * `"02 ديسمبر 2026"` + `"08:09 صباحاً"` → ISO instant, or null if either part is not unambiguous. Egypt Post publishes
 * local Cairo time with no zone; it is read as a FIXED +02:00 (Egypt observes DST in summer, when this is an hour off —
 * a known limitation, which is why the raw `date`/`time` text is always kept and shown).
 */
export function parseEgyptDateTime(date: string | null, time: string | null): string | null {
  if (!date || !time) return null;
  const dateMatch = stripMarks(toLatinDigits(date)).trim().match(/^(\d{1,2})\s+(\S+)\s+(\d{4})$/);
  if (!dateMatch) return null;
  const month = MONTHS[dateMatch[2]!.toLowerCase()];
  const day = Number(dateMatch[1]);
  const year = Number(dateMatch[3]);
  if (!month || day < 1 || day > 31) return null;

  const timeMatch = stripMarks(toLatinDigits(time)).trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(\S+)?$/);
  if (!timeMatch) return null;
  let hour = Number(timeMatch[1]);
  const minute = Number(timeMatch[2]);
  const second = Number(timeMatch[3] ?? 0);
  const meridiem = timeMatch[4]?.toLowerCase();
  if (minute > 59 || second > 59) return null;
  if (meridiem) {
    const pm = meridiem === "مساء" || meridiem === "م" || meridiem === "pm";
    const am = meridiem === "صباحا" || meridiem === "ص" || meridiem === "am";
    if (!pm && !am) return null;
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (pm ? 12 : 0);
  } else if (hour > 23) {
    return null;
  }

  const pad = (n: number, width = 2) => String(n).padStart(width, "0");
  const iso = `${pad(year, 4)}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:${pad(second)}+02:00`;
  // A real calendar date only (31 فبراير is rejected, not rolled into March).
  if (!validCalendarDay(year, month, day)) return null;
  const parsed = new Date(iso);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function validCalendarDay(year: number, month: number, day: number): boolean {
  const probe = new Date(Date.UTC(year, month - 1, day));
  return probe.getUTCFullYear() === year && probe.getUTCMonth() === month - 1 && probe.getUTCDate() === day;
}

const asRecord = (value: unknown): Record<string, unknown> | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);

function parseEvent(raw: unknown): TrackingEvent | null {
  const item = asRecord(raw);
  if (!item) return null;
  const itemStatus = cleanText(item.itemStatus);
  const mainStatus = cleanText(item.mainStatus);
  const date = cleanText(item.date);
  // A placeholder step (all-null text and date) says nothing a customer could use.
  if (!itemStatus && !mainStatus && !date) return null;
  const time = cleanText(item.time);
  return {
    description: itemStatus ?? mainStatus ?? "",
    stage: mainStatus,
    step: cleanStep(item.status),
    date,
    time,
    occurredAt: parseEgyptDateTime(date, time),
    country: cleanText(item.country),
    city: cleanText(item.city),
    location: cleanText(item.location),
    isCurrent: item.isCurrent === true,
    isFinished: item.isFinished === true,
  };
}

/** Oldest first: parsed time, then the provider's step number, then the provider's own order (the sort is stable). */
function chronological(events: TrackingEvent[]): TrackingEvent[] {
  return events
    .map((event, index) => ({ event, index }))
    .sort((a, b) => {
      const ta = a.event.occurredAt ? Date.parse(a.event.occurredAt) : null;
      const tb = b.event.occurredAt ? Date.parse(b.event.occurredAt) : null;
      if (ta !== null && tb !== null && ta !== tb) return ta - tb;
      const sa = a.event.step;
      const sb = b.event.step;
      if (sa !== null && sb !== null && sa !== sb) return sa - sb;
      return a.index - b.index;
    })
    .map(({ event }) => event);
}

export const isDeliveredEvent = (event: TrackingEvent) => event.stage === DELIVERED_STAGE || event.description === DELIVERED_DESCRIPTION;

/** Only recognised invalid-barcode responses are negative results. Other provider errors are temporary. */
export function parseEgyptPostBody(body: unknown, expectedBarcode?: string): ProviderOutcome {
  const root = asRecord(body);
  if (!root || typeof root.success !== "boolean") return { kind: "unavailable", reason: "malformed" };
  if (!root.success) {
    const errors = root.errorMessages;
    const invalid = root.data == null && Array.isArray(errors) && errors.length > 0
      && errors.every((error) => cleanText(error) === "رقم الشحنة غير صحيح");
    return invalid ? { kind: "not_found" } : { kind: "unavailable", reason: "http_error" };
  }
  if (root.errorMessages != null && (!Array.isArray(root.errorMessages) || root.errorMessages.length > 0)) {
    return { kind: "unavailable", reason: "http_error" };
  }
  if (root.data === null) return { kind: "not_found" };

  const data = asRecord(root.data);
  if (!data || !Array.isArray(data.data)) return { kind: "unavailable", reason: "malformed" };
  const barcode = cleanText(data.barcode);
  if (!barcode && data.data.length === 0) return { kind: "not_found" };
  if (!barcode || (expectedBarcode && (typeof data.barcode !== "string" || normalizeTrackingBarcode(barcode) !== expectedBarcode))) {
    return { kind: "unavailable", reason: "malformed" };
  }
  if (expectedBarcode && data.data.some((event: unknown) => !asRecord(event))) {
    return { kind: "unavailable", reason: "malformed" };
  }
  const events = chronological(data.data.map(parseEvent).filter((event): event is TrackingEvent => event !== null));
  const latest = events[events.length - 1];
  const current = [...events].reverse().find((event) => event.isCurrent) ?? latest;
  const delivered = current === latest && current !== undefined && isDeliveredEvent(current);
  const tracking: NormalizedTracking = {
    status: events.length === 0 ? "pending" : delivered ? "delivered" : "in_transit",
    currentDescription: current?.description ?? null,
    caseText: cleanText(data?.case),
    events,
  };
  return { kind: "found", tracking };
}

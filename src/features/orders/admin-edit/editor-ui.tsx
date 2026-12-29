"use client";

import { useId, type ReactNode } from "react";
import type { EditorDraft, FieldErrors } from "./admin-edit-model";

/** What every editor section receives: the working copy, a functional updater, the field errors, and whether the form is locked. */
export interface SectionProps {
  draft: EditorDraft;
  update: (change: (draft: EditorDraft) => EditorDraft) => void;
  errors: FieldErrors;
  disabled?: boolean;
}

export function Section({ title, description, id, children }: { title: string; description?: string; id?: string; children: ReactNode }) {
  const headingId = useId();
  return (
    <section id={id} aria-labelledby={headingId} className="min-w-0 border border-[var(--st-line)] bg-[var(--st-surface)] p-5">
      <h2 id={headingId} className="text-[13px] font-semibold uppercase tracking-[0.06em] text-[var(--st-ink-muted)]">{title}</h2>
      {description ? <p className="mt-1 text-[var(--st-ink-muted)]">{description}</p> : null}
      <div className="mt-4 flex min-w-0 flex-col gap-4">{children}</div>
    </section>
  );
}

/**
 * For a toolkit select whose option labels are store content (a zone, an address, a variant). A long label stays on one
 * line inside the closed control; the open list still shows it in full.
 */
export const CONTENT_SELECT = { wrapperClassName: "min-w-0", className: "[&>span:first-child]:truncate" } as const;

/**
 * Goes right after a piece of content inside a longer option label (Unicode's left-to-right mark, invisible). Without it a
 * number that follows Arabic is drawn on the wrong side of it: "متجر — 5 Brazil St" would show the 5 before the name. The
 * toolkit's select takes plain strings, so there is no element to put `dir="auto"` on. After, never before: the list's
 * type-to-find matches the start of the label.
 */
export const END_OF_CONTENT = "\u200E";

/** A toggle that reads as a checkbox: the whole row is the label, so the tap target is the row (44px+), keyboard-native, no custom roles. */
export function ToggleField({ label, description, checked, onChange, disabled }: { label: string; description?: string; checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean }) {
  return (
    <label className={`flex min-h-11 items-start gap-3 py-2 ${disabled ? "opacity-60" : "cursor-pointer"}`}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} className="mt-0.5 size-5 shrink-0 accent-[var(--st-accent)]" />
      <span className="min-w-0">
        <span className="font-medium">{label}</span>
        {description ? <span className="block text-[13px] text-[var(--st-ink-muted)]">{description}</span> : null}
      </span>
    </label>
  );
}

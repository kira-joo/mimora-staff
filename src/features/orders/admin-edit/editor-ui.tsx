"use client";

import { useId, type ReactNode, type SelectHTMLAttributes } from "react";
import type { EditorDraft, FieldErrors } from "./admin-edit-model";

/** What every editor section receives: the working copy, a functional updater, the field errors, and whether the form is locked. */
export interface SectionProps {
  draft: EditorDraft;
  update: (change: (draft: EditorDraft) => EditorDraft) => void;
  errors: FieldErrors;
  disabled?: boolean;
}

/** One native-control look for the editor's own selects — 44px tall, the toolkit's border and focus roles. */
export const CONTROL = "min-h-11 w-full rounded-md border border-[var(--st-line-strong)] bg-[var(--st-surface)] px-3 py-2 text-[var(--st-ink)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--st-focus)] disabled:opacity-60";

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

interface SelectFieldProps extends Omit<SelectHTMLAttributes<HTMLSelectElement>, "onChange" | "value"> {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: Array<{ value: string; label: string; disabled?: boolean }>;
  placeholder?: string;
  error?: string;
  description?: string;
  required?: boolean;
}

/** A labelled native select. Native on purpose: content labels can be Arabic, mixed with Latin codes, and `dir="auto"` handles that. */
export function SelectField({ label, value, onChange, options, placeholder, error, description, required, className, ...rest }: SelectFieldProps) {
  const id = useId();
  const describedBy = [description ? `${id}-d` : "", error ? `${id}-e` : ""].filter(Boolean).join(" ") || undefined;
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={id} className="font-medium">
        {label}
        {required ? <span aria-hidden="true"> *</span> : null}
      </label>
      <select
        {...rest}
        id={id}
        dir="auto"
        required={required}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className={`${CONTROL} ${className ?? ""}`}
      >
        {placeholder !== undefined ? <option value="">{placeholder}</option> : null}
        {options.map((option) => (
          <option key={option.value} value={option.value} disabled={option.disabled}>
            {option.label}
          </option>
        ))}
      </select>
      {description ? <p id={`${id}-d`} className="text-[13px] text-[var(--st-ink-muted)]">{description}</p> : null}
      {error ? <p id={`${id}-e`} className="text-[13px] text-[var(--st-status-danger)]">{error}</p> : null}
    </div>
  );
}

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

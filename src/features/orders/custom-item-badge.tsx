import { Tag } from "lucide-react";

/**
 * Marks a staff-added item that is not a catalogue product. Icon and text together — never colour alone — and the
 * same wording on every staff surface. Presentational and static, so server-rendered pages and tests share it.
 */
export function CustomItemBadge() {
  return (
    <span
      data-testid="custom-item-badge"
      className="inline-flex items-center gap-1 whitespace-nowrap rounded-sm border border-[var(--st-line-strong)] bg-[var(--st-canvas)] px-1.5 py-0.5 align-middle font-sans text-[12px] font-medium text-[var(--st-ink)]"
    >
      <Tag aria-hidden="true" className="size-3" />
      Custom item
    </span>
  );
}

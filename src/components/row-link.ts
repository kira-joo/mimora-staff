/** The attribute the row's own link carries, so a click anywhere in the row can find where the row leads. */
export const ROW_LINK_ATTRIBUTE = "data-row-link";

/** Command + click on macOS, Ctrl + click elsewhere: the browser's own "open in a new tab" gesture. */
export function wantsNewTab(event: { metaKey: boolean; ctrlKey: boolean }): boolean {
  return event.metaKey || event.ctrlKey;
}

/** Same features as every other new tab this console opens: the new page gets no handle on this one. */
export function openInNewTab(href: string): void {
  window.open(href, "_blank", "noopener");
}

/**
 * Where a middle click at `target` should lead, or null when it is not the
 * row's to handle: outside a body row, on something with its own behaviour (a
 * link already opens itself), or in the selection and actions cells, where a
 * plain click does not open the row either.
 */
export function rowHrefAt(target: Element): string | null {
  if (target.closest("a, button, input")) return null;
  const cell = target.closest("tbody td");
  if (!cell || cell.querySelector("button, input")) return null;
  return cell.closest("tr")?.querySelector(`a[${ROW_LINK_ATTRIBUTE}]`)?.getAttribute("href") ?? null;
}

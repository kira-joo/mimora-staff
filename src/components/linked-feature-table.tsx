"use client";

import type { Endpoint, EndpointSchema } from "@kira-joo/frontend-toolkit-core";
import { FeatureTable, type FeatureTableHandle, type FeatureTableProps } from "@kira-joo/frontend-toolkit-tailwind/table";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, type ForwardedRef, type MouseEvent } from "react";
import { ROW_LINK_ATTRIBUTE, openInNewTab, rowHrefAt, wantsNewTab } from "./row-link";

export type LinkedFeatureTableProps<TRow, TEndpoint extends Endpoint<EndpointSchema> = Endpoint<EndpointSchema>> = Omit<FeatureTableProps<TRow, TEndpoint>, "onRowClick"> & {
  /** The page a row leads to. */
  rowHref: (row: TRow) => string;
  ref?: ForwardedRef<FeatureTableHandle>;
};

/**
 * A `FeatureTable` whose rows are records with a page of their own. A click
 * opens the page; Command/Ctrl + click and middle click anywhere on the row
 * open it in a new tab. The first column is a real link, so the keyboard, the
 * browser's own menu and a screen reader can use the row too.
 *
 * The toolkit's `onRowClick` hands over the row but not the event, so the
 * modifier keys are read on the way down, before the row's own handler runs.
 * Rows that open something in place (a drawer) keep the plain `FeatureTable`.
 */
export function LinkedFeatureTable<TRow, TEndpoint extends Endpoint<EndpointSchema> = Endpoint<EndpointSchema>>({
  rowHref,
  columns,
  ref,
  ...table
}: LinkedFeatureTableProps<TRow, TEndpoint>) {
  const router = useRouter();
  const newTab = useRef(false);

  const linkedColumns: typeof columns = columns.map((column, position) =>
    position === 0
      ? {
          ...column,
          render: (row, index) => (
            <Link
              href={rowHref(row)}
              // A page of rows would otherwise prefetch every record on it.
              prefetch={false}
              // The link opens itself; the row underneath must not open it a second time.
              onClick={(event) => event.stopPropagation()}
              className="block underline-offset-2 hover:underline"
              {...{ [ROW_LINK_ATTRIBUTE]: "" }}
            >
              {column.render ? column.render(row, index) : String((row as Record<string, unknown>)[column.key] ?? "")}
            </Link>
          ),
        }
      : column,
  );

  function openRow(row: TRow) {
    if (newTab.current) openInNewTab(rowHref(row));
    else router.push(rowHref(row));
  }

  function middleClickHref(event: MouseEvent): string | null {
    return event.button === 1 && event.target instanceof Element ? rowHrefAt(event.target) : null;
  }

  return (
    <div
      className="contents"
      onClickCapture={(event) => {
        newTab.current = wantsNewTab(event);
      }}
      onMouseDown={(event) => {
        // Windows starts autoscroll on a middle press unless it is told not to, as it is on a link.
        if (middleClickHref(event)) event.preventDefault();
      }}
      onAuxClick={(event) => {
        const href = middleClickHref(event);
        if (href) openInNewTab(href);
      }}
    >
      <FeatureTable<TRow, TEndpoint> {...table} ref={ref} columns={linkedColumns} onRowClick={openRow} />
    </div>
  );
}

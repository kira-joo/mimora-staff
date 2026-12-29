import type { FeatureTableProps } from "@kira-joo/frontend-toolkit-tailwind/table";
import type { MouseEvent, ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listCustomersEndpoint } from "src/api/customers.endpoints";
import { LinkedFeatureTable } from "./linked-feature-table";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

type Row = { _id: string; name: string };
type Wrapper = ReactElement<{ onClickCapture: (event: MouseEvent) => void; children: ReactElement<FeatureTableProps<Row>> }>;

const row: Row = { _id: "r1", name: "منى Mona" };
const open = vi.fn();

/** The element the component returns, with the handlers it gives the toolkit's table. */
function wrapperOf(columns: FeatureTableProps<Row>["columns"]): Wrapper {
  let element: Wrapper | undefined;
  function Probe() {
    element = LinkedFeatureTable<Row>({ endpoint: listCustomersEndpoint, columns, rowHref: (item) => `/things/${item._id}` }) as Wrapper;
    return null;
  }
  renderToStaticMarkup(<Probe />);
  return element!;
}

const COLUMNS: FeatureTableProps<Row>["columns"] = [
  { key: "name", header: "Name", render: (item) => <span dir="auto">{item.name}</span> },
  { key: "_id", header: "Id", render: (item) => <span>{item._id}</span> },
];

/** What a click on the row does: the wrapper sees the event first, then the toolkit hands over the row alone. */
function clickRow(keys: { metaKey?: boolean; ctrlKey?: boolean }, wrapper = wrapperOf(COLUMNS)) {
  wrapper.props.onClickCapture({ metaKey: false, ctrlKey: false, ...keys } as MouseEvent);
  wrapper.props.children.props.onRowClick!(row);
}

beforeEach(() => {
  push.mockClear();
  open.mockClear();
  vi.stubGlobal("window", { open });
});
afterEach(() => vi.unstubAllGlobals());

describe("LinkedFeatureTable — opening a row", () => {
  it("opens the record in this tab on a plain click", () => {
    clickRow({});
    expect(push.mock.calls).toEqual([["/things/r1"]]);
    expect(open).not.toHaveBeenCalled();
  });

  it.each([["Command", { metaKey: true }], ["Ctrl", { ctrlKey: true }]])("opens it in a new tab on %s + click, and stays on the list", (_name, keys) => {
    clickRow(keys);
    expect(open.mock.calls).toEqual([["/things/r1", "_blank", "noopener"]]);
    expect(push).not.toHaveBeenCalled();
  });

  it("goes back to this tab once the key is released", () => {
    const wrapper = wrapperOf(COLUMNS);
    clickRow({ metaKey: true }, wrapper);
    clickRow({}, wrapper);
    expect(open).toHaveBeenCalledOnce();
    expect(push).toHaveBeenCalledOnce();
  });
});

describe("LinkedFeatureTable — the row's link", () => {
  const cells = (columns: FeatureTableProps<Row>["columns"]) => wrapperOf(columns).props.children.props.columns.map((column) => renderToStaticMarkup(<>{column.render?.(row, 0)}</>));

  it("makes the first column a real link around what it already showed, and leaves the others alone", () => {
    const [first, second] = cells(COLUMNS);
    expect(first).toMatch(/^<a [^>]*href="\/things\/r1"/);
    expect(first).toContain("data-row-link");
    expect(first).toContain('<span dir="auto">منى Mona</span>');
    expect(second).toBe("<span>r1</span>");
  });

  it("links a first column that has no render of its own", () => {
    expect(cells([{ key: "name", header: "Name" }])[0]).toMatch(/^<a .*>منى Mona<\/a>$/);
  });

  it("does not let the link's click reach the row, which would open the record twice", () => {
    const link = wrapperOf(COLUMNS).props.children.props.columns[0]!.render!(row, 0) as ReactElement<{ onClick: (event: MouseEvent) => void }>;
    const stopPropagation = vi.fn();
    link.props.onClick({ stopPropagation } as unknown as MouseEvent);
    expect(stopPropagation).toHaveBeenCalledOnce();
  });
});

import type { OrderLineSchema } from "./order.schema";

/** A staff-added item that is not a catalog product: no variant, no SKU, never moves stock. */
export const isCustomLine = (line: Pick<OrderLineSchema, "kind">): boolean => line.kind === "CUSTOM";

/** The name of a custom line in a locale, falling back to the other language, then to the stored `productName`. */
export function customLineName(line: Pick<OrderLineSchema, "customName" | "productName">, locale: "ar" | "en"): string {
  const other = locale === "ar" ? "en" : "ar";
  return line.customName?.[locale]?.trim() || line.customName?.[other]?.trim() || line.productName;
}

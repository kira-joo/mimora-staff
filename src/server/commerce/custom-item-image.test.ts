import { describe, expect, it } from "vitest";
import { MAX_IMAGE_URL, normalizeImageUrl } from "./custom-item-image";

describe("normalizeImageUrl", () => {
  it("accepts a full https address, with or without a file extension or a query, and trims it", () => {
    expect(normalizeImageUrl("  https://cdn.example.com/a/box.jpg ")).toBe("https://cdn.example.com/a/box.jpg");
    expect(normalizeImageUrl("https://images.example.com/photo?id=42&w=600")).toBe("https://images.example.com/photo?id=42&w=600");
  });

  it("encodes spaces and Arabic in the path, and is idempotent", () => {
    const once = normalizeImageUrl("https://cdn.example.com/صور/gift box.png")!;
    expect(once).toMatch(/^https:\/\/cdn\.example\.com\/%D8[^ ]*\/gift%20box\.png$/);
    expect(normalizeImageUrl(once)).toBe(once);
  });

  it.each([
    ["empty", "  "], ["not an address", "box.jpg"], ["http", "http://cdn.example.com/a.jpg"], ["script", "javascript:alert(1)"],
    ["inline data", "data:image/png;base64,AAAA"], ["credentials", "https://user:pass@cdn.example.com/a.jpg"], ["a bare host name", "https://localhost/a.jpg"],
    ["too long", `https://cdn.example.com/${"a".repeat(MAX_IMAGE_URL)}`],
  ])("refuses %s", (_label, value) => {
    expect(normalizeImageUrl(value)).toBeUndefined();
  });
});

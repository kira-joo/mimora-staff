/*
 * The picture of a custom (non-catalog) order item. Staff give it one of two ways: a direct link, stored as typed and
 * never copied to our storage, or an upload, stored like every other public image and named by its `publicId`.
 *
 * Imported by the console as well (the form and the DTO apply the same rule), so it carries no server-only import.
 */

/** Longest link accepted: long enough for a signed CDN address, short enough to stay a link. */
export const MAX_IMAGE_URL = 2048;

/**
 * The link as it is stored, or `undefined` when it is not one we show: a full `https` address on a real host, with no
 * credentials in it. Only its shape is judged. The server never requests it, so an address that turns out not to be a
 * picture is the browser's to discover, and every surface falls back to its placeholder. Idempotent.
 */
export function normalizeImageUrl(value: string): string | undefined {
  const text = value.trim();
  if (text === "" || text.length > MAX_IMAGE_URL) return undefined;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "" || !url.hostname.includes(".")) return undefined;
  return url.href.length > MAX_IMAGE_URL ? undefined : url.href;
}

export const normalizeTrackingBarcode = (barcode: string): string => barcode.trim().replace(/\s+/g, "").toUpperCase();

/**
 * How often the console re-asks the server for data it is already showing. Every tick is a real request against the
 * backend and its database, per open tab, so the intervals are tuned for a small store: an order that arrives is
 * visible within a couple of minutes, and a hidden tab never polls (`refetchIntervalInBackground: false` at each use).
 *
 * These are the knobs to tighten when traffic grows — a busier warehouse that needs new orders on screen sooner can
 * lower them here, in one place, and nowhere else. A staff action on these screens does not wait for the next tick:
 * mutations invalidate the affected queries and refetch immediately.
 */

/** The orders board (`features/orders/orders-board.tsx`). */
export const ORDERS_BOARD_REFRESH_MS = 120_000;

/** The Today landing page (`features/today/today-view.tsx`). */
export const TODAY_REFRESH_MS = 180_000;

/** The notification bell's unread count (`features/notifications/notification-bell.tsx`). */
export const NOTIFICATIONS_POLL_MS = 180_000;

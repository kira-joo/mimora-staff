import { NotFoundError, ServiceUnavailableError } from "@kira-joo/backend-toolkit-core";
import { getStoreDefaultLocale } from "../../content/default-locale";
import { orderRepository } from "../../core/repositories";
import { deriveOrderAccessToken } from "../../shop/order/order-access-token";

export async function getGuestOrderLink(orderId: string): Promise<string> {
  const order = await orderRepository.findOne({
    where: { _id: orderId, customerId: null },
    select: { _id: true, orderNumber: true, checkoutLocale: true },
    lean: true,
  });
  if (!order) throw new NotFoundError("Guest order not found.");

  const configuredOrigin = process.env.STOREFRONT_URL?.trim() ?? "";
  if (!URL.canParse(configuredOrigin)) throw new ServiceUnavailableError("The storefront URL is not configured.");
  const origin = new URL(configuredOrigin);
  if (origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash
    || (origin.protocol !== "https:" && (process.env.NODE_ENV === "production" || origin.protocol !== "http:"))) {
    throw new ServiceUnavailableError("The storefront URL is not configured.");
  }

  const locale = order.checkoutLocale ?? await getStoreDefaultLocale();
  const url = new URL(`/${locale}/orders/${encodeURIComponent(order.orderNumber)}`, origin);
  // Fragments stay in the browser. The storefront forwards the token in its existing access header.
  url.hash = new URLSearchParams({ t: deriveOrderAccessToken(order._id.toString()) }).toString();
  return url.href;
}

import { withTransaction } from "@kira-joo/backend-toolkit-mongoose";
import { SortOrder } from "@kira-joo/toolkit-common";
import { orderLineRepository, orderRepository } from "../core/repositories";

export const orderSnapshotOptions = { transactionOptions: { readConcern: { level: "snapshot" as const } } };

/** An edit commits totals and lines together. Read them from the same database snapshot. */
export async function readOrderLines(where: Record<string, unknown>) {
  return withTransaction(async (tx) => {
    const order = await orderRepository.findOne({ where });
    const lines = await orderLineRepository.findAll({
      where: { orderId: order._id },
      sort: { field: "lineNumber", order: SortOrder.ASC },
    });
    return tx.complete({ order, lines });
  }, orderSnapshotOptions);
}

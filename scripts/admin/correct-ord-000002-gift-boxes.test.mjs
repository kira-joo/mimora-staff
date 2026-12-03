import assert from "node:assert/strict";
import { test } from "node:test";
import mongoose from "mongoose";
import { correctGiftBoxes } from "./correct-ord-000002-gift-boxes.mjs";

const { MongoClient, ObjectId } = mongoose.mongo;
const orderId = new ObjectId("6b0aae68d15982516212f7c8");
const testUri = process.env.GIFT_BOX_TEST_URI;

test("the one-order correction is atomic, audited, and cannot be repeated", { skip: !testUri }, async () => {
  assert.match(testUri, /^mongodb:\/\/(localhost|127\.0\.0\.1):/);
  const client = new MongoClient(testUri);
  const db = client.db(`mimora_test_gift_boxes_${process.pid}`);
  try {
    await db.collection("orders").insertOne({
      _id: orderId, orderNumber: "ORD-000002", status: "SHIPPED", invoiceNumber: "INV-000002",
      subtotal: 795, fulfilment: { mode: "DELIVERY", fee: 110 }, total: 905, tax: 0, discount: 0, refundedTotal: 0,
      invoiceSnapshot: { tax: { mode: "ADDED", rate: 0 } },
      updatedAt: new Date("2026-12-03T10:03:41.968Z"),
      payment: { method: "COD", status: "NOT_REQUIRED" },
      tracking: { carrierName: "Egypt Post", trackingNumber: "test-number" },
      timeline: [{ type: "ORDER_SHIPPED", at: new Date("2026-12-03T10:03:41.950Z"), actorType: "STAFF" }],
    });
    await db.collection("orderlines").insertOne({ orderId, quantity: 1, unitPrice: 795, lineTotal: 795 });
    await db.collection("stockmovements").insertOne({ orderId, delta: -1 });
    const before = await db.collection("orders").findOne({ _id: orderId });

    await correctGiftBoxes(client, db);
    assert.deepEqual(await db.collection("orders").findOne({ _id: orderId }), before);
    await db.collection("orders").updateOne({ _id: orderId }, { $set: { status: "DELIVERED" } });
    await assert.rejects(correctGiftBoxes(client, db, { apply: true }), /reviewed order state/);
    await db.collection("orders").updateOne({ _id: orderId }, { $set: { status: "SHIPPED" } });

    const result = await correctGiftBoxes(client, db, { apply: true });
    assert.deepEqual(result.before, { giftWrap: null, total: 905 });
    assert.deepEqual(result.after, { giftWrap: { quantity: 2, unitFee: 50, fee: 100 }, total: 1005 });
    const updated = await db.collection("orders").findOne({ _id: orderId });
    assert.deepEqual(updated.timeline.slice(0, -1), before.timeline);
    assert.deepEqual(updated.timeline.at(-1).metadata.after, result.after);
    assert.deepEqual(updated.tracking, before.tracking);
    assert.equal(updated.invoiceNumber, before.invoiceNumber);
    await assert.rejects(correctGiftBoxes(client, db, { apply: true }), /reviewed order state/);
    assert.equal(await db.collection("stockmovements").countDocuments({ orderId }), 1);
    assert.equal(await db.collection("orderlines").countDocuments({ orderId }), 1);
  } finally {
    await db.dropDatabase();
    await client.close();
  }
});

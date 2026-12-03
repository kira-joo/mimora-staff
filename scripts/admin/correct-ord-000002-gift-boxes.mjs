// One approved correction for ORD-000002. Defaults to a read-only dry run.
// Set MONGODB_URI and MONGODB_DB for the reviewed Atlas target. Use --apply to write.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import mongoose from "mongoose";

const { BSON, Double, MongoClient, ObjectId } = mongoose.mongo;
const orderId = new ObjectId("6b0aae68d15982516212f7c8");
const orderNumber = "ORD-000002";
const invoiceNumber = "INV-000002";
const reviewedAt = new Date("2026-12-03T10:03:41.968Z");
const giftWrap = { quantity: 2, unitFee: 50, fee: 2 * 50 };

function protectedFields(order, timeline) {
  const fields = { ...order, timeline };
  delete fields.giftWrap;
  delete fields.total;
  delete fields.updatedAt;
  return fields;
}

function fingerprint(value) {
  return createHash("sha256").update(BSON.EJSON.stringify(value, { relaxed: false })).digest("hex");
}

export async function correctGiftBoxes(client, db, { apply = false } = {}) {
  return client.withSession(async (session) => {
    const options = { session };
    const orders = db.collection("orders");
    const snapshot = async () => {
      const order = await orders.findOne({ _id: orderId, orderNumber }, options);
      const lines = await db.collection("orderlines").find({ orderId }, options).sort({ _id: 1 }).toArray();
      const movements = await db.collection("stockmovements").find({ orderId }, options).sort({ _id: 1 }).toArray();
      return { order, lines, movements };
    };
    const result = await session.withTransaction(async () => {
      const before = await snapshot();
      const order = before.order;
      assert(order?.status === "SHIPPED" && order.updatedAt?.getTime() === reviewedAt.getTime()
        && order.invoiceNumber === invoiceNumber && order.payment?.method === "COD"
        && order.payment.status === "NOT_REQUIRED" && order.giftWrap === undefined && order.tracking?.trackingNumber
        && order.invoiceSnapshot?.tax?.mode === "ADDED" && order.invoiceSnapshot.tax.rate === 0
        && Number(order.subtotal) === 795 && Number(order.discount) === 0 && Number(order.tax) === 0
        && Number(order.fulfilment?.fee) === 110 && Number(order.total) === 905
        && Number(order.refundedTotal) === 0, "Order no longer matches the reviewed order state.");
      const linesSubtotal = before.lines.reduce((cents, line) => {
        const total = Math.round(Number(line.lineTotal) * 100);
        assert.equal(total, Math.round(Number(line.unitPrice) * 100) * line.quantity, "Existing line total is inconsistent.");
        return cents + total;
      }, 0);
      assert.equal(linesSubtotal, 79500, "Merchandise subtotal changed.");
      const newTotal = (linesSubtotal + (Number(order.fulfilment.fee) + giftWrap.fee) * 100) / 100;
      assert.equal(newTotal, 1005, "Computed total differs from the approved total.");
      const changes = { before: { giftWrap: null, total: Number(order.total) }, after: { giftWrap, total: newTotal } };
      if (!apply) return { changes, lineCount: before.lines.length, movementCount: before.movements.length };

      const at = new Date();
      const event = {
        type: "ORDER_EDITED", at, actorType: "SYSTEM",
        reason: "Operator-approved correction for two gift boxes already included in the shipped parcel.",
        metadata: { correction: "ORD-000002-gift-boxes", ...changes },
      };
      const write = await orders.updateOne(
        { _id: orderId, orderNumber, updatedAt: reviewedAt, status: "SHIPPED", giftWrap: { $exists: false } },
        { $set: { giftWrap: { quantity: giftWrap.quantity, unitFee: new Double(giftWrap.unitFee), fee: new Double(giftWrap.fee) }, total: new Double(newTotal), updatedAt: at },
          $push: { timeline: event } },
        options,
      );
      assert.equal(write.modifiedCount, 1, "The approved document was not updated.");
      const after = await snapshot();
      assert.deepEqual(after.order.giftWrap, giftWrap);
      assert.equal(after.order.total, newTotal);
      assert.deepEqual(after.order.timeline.at(-1), event);
      assert.deepEqual(protectedFields(after.order, after.order.timeline.slice(0, -1)), protectedFields(order, order.timeline));
      assert.deepEqual(after.lines, before.lines);
      assert.deepEqual(after.movements, before.movements);
      return { changes, lineCount: after.lines.length, movementCount: after.movements.length, storedFingerprint: fingerprint(after) };
    }, { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } });

    if (apply) {
      const committed = await snapshot();
      assert(fingerprint(committed) === result.storedFingerprint, "Committed order or linked records changed during verification.");
    }
    return { orderNumber, invoiceNumber, status: "SHIPPED", applied: apply, subtotal: 795, shippingFee: 110, discount: 0, tax: 0,
      lineCount: result.lineCount, movementCount: result.movementCount, ...result.changes };
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mode, ...extra] = process.argv.slice(2);
  const uri = process.env.MONGODB_URI;
  const dbName = process.env.MONGODB_DB;
  try {
    assert(extra.length === 0 && [undefined, "--apply"].includes(mode), "Expected no arguments for a dry run, or --apply.");
    assert(uri?.startsWith("mongodb+srv://") && new URL(uri).hostname === "mimora.jdp6say.mongodb.net" && dbName === "mimora", "Unexpected Atlas target.");
    const client = new MongoClient(uri, { appName: "mimora-ord-000002-correction", maxPoolSize: 2, serverSelectionTimeoutMS: 12000, readConcern: { level: "majority" } });
    try {
      console.log(JSON.stringify(await correctGiftBoxes(client, client.db(dbName), { apply: mode === "--apply" }), null, 2));
    } finally {
      await client.close();
    }
  } catch (error) {
    // Assertion failures can carry actual order documents, and driver failures can include connection details.
    const safeMessage = typeof error.message === "string" && error.message.length < 130 && !error.message.includes("\n")
      && ["Order no longer", "Merchandise subtotal", "Computed total", "Committed order", "Existing line", "The approved", "Expected no", "Unexpected Atlas"].some(prefix => error.message.startsWith(prefix))
      ? error.message : "Correction or verification failed. Re-read the order before retrying.";
    console.error(safeMessage);
    process.exitCode = 1;
  }
}

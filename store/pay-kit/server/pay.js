import { env } from "cloudflare:workers";
import { db } from "./db.js";
import { HttpError, assertPaymentsOpen, chainOf, checkWhole, getApiKey, getPayment, goods, piRequest, rateNow, sameAmount, testPrice, told } from "./core.js";
import { CLOSE_AFTER_MS, isLate, isOrderId, publicOrder, readOrder } from "./orders.js";
import { endPayment } from "./unpaid.js";
import { piOf } from "./rate.js";

/*
  Follows Pi's official pages (read 2026-12-24):
    https://developers.minepi.com/docs/accept-payment/Payments
    https://developers.minepi.com/docs/accept-payment/DevPayFlow
    https://developers.minepi.com/docs/api-reference/PlatformAPI
*/
const HOLD_MS = 30 * 60 * 1000;      // limited pieces are kept 30 minutes for an open payment
const QUOTE_MS = 60 * 1000;          // from pressing pay until Pi asks this server: seconds, and never longer than this
const isCancelled = (p) => !!(p.status && (p.status.cancelled || p.status.user_cancelled));
const act = (paymentId, what, body) => piRequest("/payments/" + encodeURIComponent(paymentId) + "/" + what, { method: "POST", auth: "Key " + getApiKey(), body });
/** What the order was in Pi when this payment was approved. A payment that was approved is good for its own amount, also when the order was priced again since. */
const approvedAs = (o, paymentId) => { const a = (o.asked || []).find((x) => x.paymentId === paymentId); return a ? piOf(o, a.rate) : null; };
const notWaiting = (o) => new HttpError(409, o.status === "cancelled" ? "This order was cancelled or expired." : "This order is already paid.");
/** Money that Pi confirmed is written down also while the template's own database does not answer: its pieces were looked at before Pi let the money go. */
const piecesOf = async (o) => { const list = await goods(env, o.items.map((i) => i.id)).catch((e) => { console.error("Stock not read:", o.id, e.message); return new Map(); }); return o.items.map((i) => ({ id: i.id, qty: i.qty, stock: (list.get(i.id) || {}).stock ?? null })); };

/** An order, ended first if its 24 hours are over. */
export async function loadOrder(id) {
  const o = await readOrder(id); if (!o || !isLate(o)) return o;
  if (o.paymentId) { if (Date.now() - (o.piAsked || 0) < 60000) return o; await db.patchUnpaid(id, { piAsked: Date.now() }); } return endLate(o);
}
/** The 24 hours are over. Pi is asked first: money that was sent finishes the order, and a payment with no money is ended on Pi, so it cannot be paid later. While Pi does not answer, the order stays as it is. */
export async function endLate({ id, uid, paymentId }) {
  if (paymentId) try { if (await endPayment(paymentId)) { await finalizePayment({ paymentId, user: { uid } }).catch((e) => console.error("Paid, not finished yet:", id, e.message)); return readOrder(id); } }
    catch (e) { console.error("Not cancelled, Pi did not answer:", id, e.message); return readOrder(id); }
  return (await db.cancelUnpaid(id, "Not paid within 24 hours", "system")).order;
}

/** The customer pressed pay: the amount in Pi at the price of this moment. The earlier payment of the order was ended on Pi before this is called, so two are never asked for. */
export async function quoteOrder(o) {
  assertPaymentsOpen(); if (o.status !== "awaiting_payment") throw notWaiting(o);
  if (o.test !== (testPrice() != null)) { await db.cancelUnpaid(o.id, "Its price is not valid any more", "system"); throw new HttpError(409, "This order was cancelled or expired."); }      // the trial price ended, or began, since
  const fresh = await db.patchUnpaid(o.id, { ...piOf(o, await rateNow()), quotedAt: Date.now() }, { paymentId: o.paymentId }); if (!fresh) throw new HttpError(409, "Another payment for this order is already in progress."); return fresh;
}

/** The order a payment belongs to, after checking its owner, direction, network and amount to the last decimal. */
async function orderForPayment(payment, user, read) {
  const id = payment && payment.metadata && payment.metadata.orderId; if (!isOrderId(id)) throw new HttpError(400, "This payment is not linked to an order.");
  const o = await read(id); if (!o) throw new HttpError(404, "Order not found.");
  if (o.uid !== user.uid || payment.user_uid !== user.uid) throw new HttpError(403, "This order belongs to another account.");
  if (payment.direction && payment.direction !== "user_to_app") throw new HttpError(400, "Unexpected payment direction.");
  if (payment.network && payment.network !== chainOf().name) throw new HttpError(400, "This payment was made on another Pi network.");
  if (!sameAmount(payment.amount, (approvedAs(o, payment.identifier) || o).total)) throw new HttpError(400, "The payment amount does not match the order. Please refresh the page and try again."); return o;
}

export async function approvePayment({ paymentId, user }) {
  assertPaymentsOpen(); const payment = await getPayment(paymentId); if (isCancelled(payment)) throw new HttpError(409, "This payment was cancelled."); const o = await orderForPayment(payment, user, loadOrder);
  if (o.status !== "awaiting_payment") { if (o.status === "paid" && o.paymentId === paymentId) return { ok: true }; throw notWaiting(o); }
  if (o.test !== (testPrice() != null)) throw new HttpError(409, "This order was cancelled or expired.");
  if (!approvedAs(o, paymentId) && Date.now() - o.quotedAt > QUOTE_MS) throw new HttpError(409, "The price of Pi has changed. Please press pay again.");
  if (o.paymentId && o.paymentId !== paymentId) {      // an earlier attempt: ended on Pi, unless money was sent
    const old = await getPayment(o.paymentId).catch((e) => { if (e.status === 404) return null; throw e; });
    if (old && old.transaction && old.transaction.txid) throw new HttpError(409, "Another payment for this order is already in progress."); if (old && !isCancelled(old)) await act(o.paymentId, "cancel");
  }
  // Pieces are kept for this buyer BEFORE Pi lets the money go, so one piece is never sold twice.
  const list = await goods(env, o.items.map((i) => i.id)), missing = o.items.find((i) => !list.has(i.id)); if (missing) throw new HttpError(409, `"${missing.name}" is no longer available.`);
  await checkWhole(env, o.items, o.customer);
  const held = await db.hold(o.id, o.items.map((i) => ({ id: i.id, qty: i.qty, stock: list.get(i.id).stock })), HOLD_MS); if (!held.ok) throw new HttpError(409, `"${o.items.find((i) => i.id === held.id).name}" is no longer available.`);
  if (o.paymentId !== paymentId && !(await db.patchUnpaid(o.id, { paymentId, asked: [...(o.asked || []), { paymentId, rate: o.rate, at: Date.now() }].slice(-20) }, { paymentId: o.paymentId, total: o.total, quotedAt: o.quotedAt }))) throw new HttpError(409, "This order is no longer waiting for payment.");
  if (!(payment.status && payment.status.developer_approved) && !(await act(paymentId, "approve")).ok) throw new HttpError(502, "Pi could not approve this payment."); return { ok: true };
}

/** Pi has a transaction and its answer was not a yes: the order keeps a mark and its pieces, and Pi is asked again. It is not paid before that. */
async function notSure(o, payment, text, status = 502) {
  const txid = (payment.transaction && payment.transaction.txid) || ""; if (txid || (payment.status && payment.status.developer_completed)) await db.moneySent(o.id, { paymentId: payment.identifier, txid }, await piecesOf(o)); throw new HttpError(status, text);
}
/** Completes the payment on Pi, then marks the order paid. Safe to call twice. The order is paid only after Pi answers /complete successfully and shows the transaction. */
export async function finalizePayment({ paymentId, txid, user }) {
  let payment = await getPayment(paymentId); if (isCancelled(payment)) throw new HttpError(409, "This payment was cancelled."); const o = await orderForPayment(payment, user, readOrder);
  if (!(payment.status && payment.status.developer_completed)) {
    const use = (typeof txid === "string" && txid) || (payment.transaction && payment.transaction.txid) || null; if (!use) throw new HttpError(400, "Missing transaction id.");
    const r = await act(paymentId, "complete", { txid: use }); if (!r.ok) await notSure(o, payment, "Pi could not confirm this payment yet."); payment = r.data || payment;
  }
  if (!(payment.status && payment.status.developer_completed)) throw new HttpError(502, "The payment is not completed.");
  const sure = (p) => !!(p.transaction && p.transaction.txid) && !(p.status && p.status.transaction_verified === false); if (!sure(payment)) payment = await getPayment(paymentId);
  if (!sure(payment)) await notSure(o, payment, "Pi could not confirm this payment yet."); if (payment.transaction.verified === false) await notSure(o, payment, "The blockchain transaction does not match this payment.", 409);
  const saved = await db.recordPayment(o.id, { paymentId, txid: payment.transaction.txid, network: payment.network || null, amount: Number(payment.amount), items: await piecesOf(o), paid: approvedAs(o, paymentId) }); if (!saved.order) throw new HttpError(404, "Order not found.");
  if (saved.changed) { console.log((saved.duplicate ? "SECOND_PAYMENT " : saved.order.refundNeeded ? "ORDER_REFUND_NEEDED " : "ORDER_PAID ") + JSON.stringify({ orderId: o.id, paymentId })); await told(env, "paid", publicOrder(saved.order), "paid:" + paymentId); }
  return { ok: true, order: publicOrder(saved.order) };
}

/** The customer may have paid and closed the page: Pi is asked about every payment that was approved and whose order still waits. When: nextAsk in checkout-db.js. */
export async function askWaiting() {
  for (const o of await db.waitingToAsk(8)) try {      // Cloudflare's free plan allows 50 outside requests in one run
    if (isLate(o)) { await endLate(o); continue; } const p = await getPayment(o.paymentId); if (!isCancelled(p) && p.transaction && p.transaction.txid) await finalizePayment({ paymentId: o.paymentId, user: { uid: o.uid } });
  } catch (e) { console.error("Waiting order:", o.id, e.message); }
}
/** What the template did not take yet: told again, as the order is now. */
export async function retell() {
  for (const x of await db.untold(10)) {
    if (x.what === "gift") { const t = await db.transfer(x.id); if (t) await told(env, "gift", { id: t.id, person: t.person, amount: t.amount, message: t.message, txid: t.txid }, x.k); else await db.toldDone(x.k); continue; }
    const o = await readOrder(x.id); if (!o) { await db.toldDone(x.k); continue; } await told(env, x.what, publicOrder(o), x.k);
  }
}
/** The merchant changed an order on the template's own page: the same step here, so a refund opens at the right time. Only forward, and never for money that is not confirmed. Not told back. */
export const follow = (prefix, status) => db.follow(prefix, status);
/** The hourly timer: the closed orders that once had a payment, and the old ones that never had one. */
export async function hourly() {
  for (const x of await db.closedToAsk(3)) {
    const p = await getPayment(x.paymentId).catch(() => null); if (!p) continue;
    if (isCancelled(p) && !(p.transaction && p.transaction.txid)) await db.closedDone(x.paymentId); else if (p.transaction && p.transaction.txid) await finalizePayment({ paymentId: x.paymentId, user: { uid: x.uid } }).catch((e) => console.error("Not confirmed yet:", x.id, e.message));
  }
  await retell(); await db.endOld(24 * 3600 * 1000); await db.wakeToAsk(); await db.tidy();
}
/** The owner ends an order whose money Pi never confirmed. Pi is asked once more first, and while it does not answer nothing is ended. */
export async function closeUnconfirmed(id) {
  const o = await loadOrder(id), m = o && o.moneySent; if (!o) throw new HttpError(404, "Order not found."); if (o.status !== "awaiting_payment" || !m || Date.now() - m.at <= CLOSE_AFTER_MS) throw new HttpError(409, "This order cannot be closed now. Please refresh the page.");
  await getPayment(m.paymentId).catch((e) => { if (e.status !== 404) throw new HttpError(503, "Pi did not answer. Please try again."); });
  await finalizePayment({ paymentId: m.paymentId, user: { uid: o.uid } }).catch((e) => console.error("Before closing:", id, e.message)); return (await db.cancelUnpaid(id, "Closed by the owner: Pi did not confirm the payment", "store")).order;
}

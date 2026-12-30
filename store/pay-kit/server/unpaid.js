import { db } from "./db.js";
import { HttpError, getApiKey, getPayment, piRequest } from "./core.js";
import { finalizePayment } from "./pay.js";

/* One product waits in one unpaid order only. Pi is always asked first: an order whose money was already sent is finished, never cancelled. */
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const isOpen = (p) => !(p.status && (p.status.cancelled || p.status.user_cancelled));
const hasMoney = (p) => !!(p.transaction && p.transaction.txid);

/**
 * Ends a payment that was started and not finished. True when money was already sent for it: then it is not ended.
 * Pi's docs give no answer codes for /cancel, so what decides is the payment itself, read again a few times, never the answer code.
 */
export async function endPayment(paymentId) {
  const read = () => getPayment(paymentId).catch((e) => { if (e.status === 404) return null; throw e; });
  let p = await read(); if (!p || !isOpen(p)) return false; if (hasMoney(p)) return true; const said = [];
  for (const wait of [0, 500, 1000, 2000]) {
    if (wait) await pause(wait); const r = await piRequest("/payments/" + encodeURIComponent(paymentId) + "/cancel", { method: "POST", auth: "Key " + getApiKey() }); said.push(r.status);
    p = r.ok && r.data && r.data.status && !isOpen(r.data) ? r.data : await read(); if (!p) return false; if (hasMoney(p)) return true; if (!isOpen(p)) return false;
  }
  console.error("PAYMENT_NOT_ENDED " + JSON.stringify({ paymentId, answers: said }));
  throw new HttpError(502, "Pi has not closed the unfinished payment yet, and shows no money sent for it. Your order is still saved. Please wait a minute, then press the button again.");
}
export const moneySent = async (order) => !!order.paymentId && endPayment(order.paymentId);
const finish = (o, user) => finalizePayment({ paymentId: o.paymentId, user }).catch((e) => console.error("Earlier order:", e.message));
const replace = async (o) => (await db.cancelUnpaid(o.id, "Replaced by a newer order with the same item", "system")).changed;
const alreadyPaid = (id) => new HttpError(409, `Your earlier order ${id} has the same item, and its payment was already sent. Please see your orders before you buy it again.`);

/** Before a new order: the buyer's unpaid orders that hold any of its products. Refused when one of them was in fact paid. */
export async function earlierUnpaid(user, items) {
  const ids = new Set((Array.isArray(items) ? items : []).map((i) => i && i.id)), list = (await db.unpaidOf(user.uid)).filter((o) => o.items.some((i) => ids.has(i.id)));
  for (const o of list) if (o.moneySent || (await moneySent(o))) { await finish(o, user); throw alreadyPaid(o.id); } return list;
}
/** After the new order exists: the earlier ones end. Their other products are given back, for the cart. */
export async function replaceEarlier(list, order) {
  const back = new Map(), now = new Set(order.items.map((i) => i.id));
  for (const o of list) if (await replace(o)) for (const i of o.items) if (!now.has(i.id)) back.set(i.id, Math.max(back.get(i.id) || 0, i.qty)); return [...back].map(([id, qty]) => ({ id, qty }));
}

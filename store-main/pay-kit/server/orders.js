import crypto from "node:crypto";
import { db } from "./db.js";
import { SETTINGS } from "../store.settings.js";
import { HttpError, assertPaymentsOpen, clean, cleanMultiline, checkWhole, goods, newId, rateNow, shippingPrice, testPrice } from "./core.js";
import { readContact, readLocation } from "./address.js";
import { cents, piOf } from "./rate.js";

export const PAY_WINDOW_MS = 24 * 3600 * 1000;      // an unpaid order is cancelled after 24 hours
export const TOKEN_MS = 30 * 60 * 1000;             // the QR payment link works for 30 minutes
export const CLOSE_AFTER_MS = 3 * 86400000;         // after this time without an answer of Pi, the owner may close an order whose money was sent
export const MAX_QTY = 10;
export const isOrderId = (id) => typeof id === "string" && new RegExp(`^${SETTINGS.orderPrefix}-[0-9A-F]{10}$`).test(id);
export const readOrder = async (id) => (isOrderId(id) ? db.order(id) : null);
export const isLate = (o) => o.status === "awaiting_payment" && !o.moneySent && Date.now() - o.createdAt > PAY_WINDOW_MS;
export const newToken = () => ({ payToken: crypto.randomBytes(18).toString("hex"), payTokenExp: Date.now() + TOKEN_MS });

const u = (n) => Math.round(Number(n) * 1e7);
/** Everything that was paid for this order went back to the customer. */
export function isRefunded(o) {
  const paid = [...(o.txid ? [[o.txid, o.total]] : []), ...(o.extraPayments || []).map((x) => [x.txid, x.amount])];
  return paid.length > 0 && paid.every(([txid, amount]) => (o.refunds || []).filter((r) => r.payment === txid).reduce((n, r) => n + u(r.amount), 0) >= u(amount));
}
/** What the customer may see: also the receipt. Never the pay token, unless asked for right after creation. */
export function publicOrder(o, { withToken = false } = {}) {
  const { payToken, payTokenExp, paymentId, moneySent, asked, piAsked, quotedAt, sites, ...rest } = o;
  if (rest.extraPayments) rest.extraPayments = rest.extraPayments.map(({ txid, amount, at }) => ({ txid, amount, at })); if (isRefunded(o)) rest.refunded = true;
  return withToken ? { ...rest, payToken, payTokenExp } : rest;
}

/** usd is the price in dollars, and stays as long as the order waits. The amounts in Pi are worked out again each time the customer presses pay (quoteOrder in pay.js), and change no more after the payment. */
export async function createOrder({ env, user, body }) {
  assertPaymentsOpen(); const raw = Array.isArray(body.items) ? body.items : []; if (raw.length < 1 || raw.length > 20) throw new HttpError(400, "Your cart is empty.");
  const qtyById = new Map();
  for (const it of raw) { const id = clean(it && it.id, 60), qty = Number(it && it.qty); if (!id || !Number.isInteger(qty) || qty < 1) throw new HttpError(400, "Invalid quantity."); qtyById.set(id, (qtyById.get(id) || 0) + qty); }
  const ids = [...qtyById.keys()], list = await goods(env, ids), sold = await db.sold(ids), items = []; let subtotal = 0;
  for (const id of ids) {
    const p = list.get(id), qty = qtyById.get(id); if (!p) throw new HttpError(400, "One of the products is no longer available. Please refresh the page.");
    const limit = p.stock != null ? Math.min(MAX_QTY, p.stock - (sold[id] || 0)) : MAX_QTY; if (limit < 1) throw new HttpError(409, `"${p.name}" is no longer available.`); if (qty > limit) throw new HttpError(409, `Only ${limit} available of "${p.name}".`);
    subtotal = cents(subtotal + p.usd * qty); items.push({ id, name: clean(p.name, 200), img: clean(p.img, 500), qty, usd: p.usd, shippable: p.shippable });
  }
  const needsShipping = items.some((i) => i.shippable); let shipping = null;
  if (needsShipping) {
    const opt = SETTINGS.shipping.find((s) => s.id === body.shippingId); if (!opt) throw new HttpError(400, "Please choose a shipping option.");
    const usd = shippingPrice(opt, subtotal); if (usd == null) throw new HttpError(409, "The delivery price is not set yet. Please message us."); shipping = { id: opt.id, nameEn: opt.nameEn, nameAr: opt.nameAr, days: opt.days, usd };
  }
  const usd = cents(subtotal + (shipping ? shipping.usd : 0)); if (cents(Number(body.seenUsd)) !== usd) throw new HttpError(412, "The prices have changed. Please look at the new total before you pay.");
  const customer = { ...readContact(body.customer, { required: true, address: needsShipping }), notes: cleanMultiline((body.customer || {}).notes, 300) }, location = needsShipping ? readLocation(body.location) : null;      // the position is kept with this order only
  await checkWhole(env, items, customer);
  const rate = await rateNow(), now = Date.now();
  const order = { id: newId(SETTINGS.orderPrefix + "-"), uid: user.uid, username: user.username, status: "awaiting_payment", usd, ...piOf({ items, shipping, usd }, rate), quotedAt: now, currency: "Pi", test: testPrice() != null,
    customer, ...(location ? { location } : {}), createdAt: now, updatedAt: now, ...newToken(), history: [{ status: "awaiting_payment", at: now, note: "Order created", by: "customer" }] };
  await db.addOrder(order); if (body.saveDetails !== false) { const { notes, ...details } = customer; await db.set("details:" + user.uid, details); } return order;
}

import crypto from "node:crypto";
import { db } from "./db.js";
import { SETTINGS } from "../store.settings.js";
import { HttpError, clean, getPayment, getUser, goods, rateLimit, refundsOpen, requireOwner, shippingPrice, testPrice, told } from "./core.js";
import { approvePayment, closeUnconfirmed, finalizePayment, follow, hourly, loadOrder, quoteOrder } from "./pay.js";
import { CLOSE_AFTER_MS, MAX_QTY, createOrder, newToken, publicOrder } from "./orders.js";
import { earlierUnpaid, endPayment, moneySent, replaceEarlier } from "./unpaid.js";
import { FRESH, withAge } from "./rate.js";
import { approveRefund, cancelRefund, checkOpen, checkTransfer, createRefund, loadTransfer, refundable, seen, sendRefund } from "./refunds.js";

import { createGift, gifts } from "./gifts.js";
import { approveDetails, invoiceFile, invoiceLink, previewLink, saveDetails, storeDetails, storeForOwner } from "./invoice.js";

export { CheckoutDB } from "./checkout-db.js";
export { follow };

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
const sameToken = (a, b) => { const x = Buffer.from(String(a || "")), y = Buffer.from(String(b || "")); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const wasSent = ({ status: s = {}, transaction }) => !s.cancelled && !s.user_cancelled && !!(transaction && transaction.txid);
async function ownOrder(user, id) { const o = await loadOrder(clean(id, 20)); if (!o) throw new HttpError(404, "Order not found."); if (o.uid !== user.uid) throw new HttpError(403, "This order belongs to another account."); return o; }
const forOwner = async (o) => ({ ...publicOrder(o), payments: refundable(o), transfers: (await db.transfersOf(o.id)).map(seen), ...(o.moneySent && o.status === "awaiting_payment" ? { moneySent: { at: o.moneySent.at, close: Date.now() - o.moneySent.at > CLOSE_AFTER_MS } } : {}) });

let kept = null;      // the last price, for as long as the store would not ask for a new one either
const ROUTES = {
  /** What the page may know. Nothing secret belongs here. */
  "GET config": async ({ env, request }) => ({ storeName: (await storeDetails()).name, network: env.NETWORK, piClientId: env.PI_CLIENT_ID || "", piSandbox: env.PI_SANDBOX === "true", pinetUrl: env.PI_APP_PINET_URL || "", places: env.PLACES || "off", askEmail: !!SETTINGS.askEmail, country: (request.cf && request.cf.country) || "", test: testPrice(), refunds: refundsOpen(),
    shipping: SETTINGS.shipping.map((s) => ({ ...s, usd: shippingPrice(s, 0), freeOver: testPrice() == null ? s.freeOver ?? null : null })), rate: withAge(await db.piRate(true).catch(() => null)) }),
  "GET rate": async () => { if (!kept || Date.now() - kept.at >= FRESH) kept = await db.piRate(); return { rate: withAge(kept) }; },

  /** What is in the cart, as the server sees it: names and prices of now. Nothing is written. */
  "POST cart": async ({ env, body, request }) => {
    await rateLimit(clean(request.headers.get("cf-connecting-ip"), 60) || "all", "cart", 240, 3600);
    const raw = (Array.isArray(body.items) ? body.items : []).slice(0, 20).map((i) => ({ id: clean(i && i.id, 60), qty: Math.max(1, Math.floor(Number(i && i.qty)) || 1) })), ids = raw.map((i) => i.id), [list, sold] = await Promise.all([goods(env, ids), db.sold(ids)]);
    return { items: raw.map((i) => { const p = list.get(i.id); return p ? { ...i, name: p.name, img: p.img, usd: p.usd, shippable: p.shippable, left: p.stock == null ? MAX_QTY : Math.min(MAX_QTY, Math.max(0, p.stock - (sold[i.id] || 0))) } : { ...i, gone: true }; }) };
  },

  /* ---------------------------------------------------- the customer */
  "GET details": async ({ user }) => ({ details: (await db.get("details:" + user.uid)) || {} }),
  "DELETE details": async ({ user }) => { await db.del("details:" + user.uid); return { ok: true }; },
  "GET orders": async ({ user, q }) => {
    if (!q.o) return { orders: (await db.ordersOf(user.uid)).map((o) => publicOrder(o)) }; const o = await ownOrder(user, q.o);
    if (q.t) { if (!sameToken(q.t, o.payToken)) throw new HttpError(403, "This payment link is not valid."); if (Date.now() > o.payTokenExp) throw new HttpError(410, "This payment link expired. Please start the checkout again."); } return { order: publicOrder(o) };
  },
  /** { items: [{ id, qty }], customer, shippingId, location, seenUsd: the total the customer saw, saveDetails }. It takes the place of an unpaid order with the same product. */
  "POST orders": async ({ env, user, body }) => { await rateLimit(user.uid, "order", 20, 3600); const earlier = await earlierUnpaid(user, body.items), o = await createOrder({ env, user, body }); return { status: 201, order: publicOrder(o, { withToken: true }), back: await replaceEarlier(earlier, o) }; },
  "POST orders/cancel": async ({ user, body }) => {
    const o = await ownOrder(user, body.orderId); if (o.status !== "awaiting_payment") throw new HttpError(409, "Only unpaid orders can be cancelled here. For paid orders please message us."); if (o.moneySent || (await moneySent(o))) throw new HttpError(409, "The payment for this order was already sent, so it cannot be cancelled.");
    const r = await db.cancelUnpaid(o.id, "Cancelled by the customer", "customer"); if (!r.changed) throw new HttpError(409, "This order was just paid, so it cannot be cancelled here. Please message us."); return { order: publicOrder(r.order) };
  },
  /** Pay was pressed: the amount in Pi at the price of this moment. paymentSent: it was in fact paid already, and is never asked for twice. */
  "POST orders/quote": async ({ user, body }) => {
    const o = await ownOrder(user, body.orderId); await rateLimit(user.uid, "quote", 60, 3600); if (o.status !== "awaiting_payment") return { order: publicOrder(o) };
    if (await moneySent(o)) { await finalizePayment({ paymentId: o.paymentId, user }).catch((e) => console.error("Before a new price:", e.message)); return { order: publicOrder(await loadOrder(o.id)), paymentSent: true }; } return { order: publicOrder(await quoteOrder(o)) };
  },
  /** My order now; a payment that was sent but not finished is finished first. */
  "POST orders/check": async ({ user, body }) => {
    const o = await ownOrder(user, body.orderId); if (o.status !== "awaiting_payment" || !o.paymentId || !wasSent(await getPayment(o.paymentId))) return { order: publicOrder(o), paymentSent: false };
    try { return { order: (await finalizePayment({ paymentId: o.paymentId, user })).order, paymentSent: true }; } catch (e) { console.error("Order check:", e.message); return { order: publicOrder(await loadOrder(o.id)), paymentSent: true }; }
  },
  /** A new QR payment link; the old one stops working. */
  "POST orders/renew": async ({ user, body }) => { const o = await ownOrder(user, body.orderId), fresh = o.status === "awaiting_payment" && (await db.patchUnpaid(o.id, newToken())); if (!fresh) throw new HttpError(409, "This order is not waiting for payment."); return { order: publicOrder(fresh, { withToken: true }) }; },

  /** { orderId, lang, tz } -> a link to the PDF that works for ten minutes. */
  "POST invoice/link": async ({ user, body }) => { const o = await ownOrder(user, body.orderId); await rateLimit(user.uid, "invoice", 40, 3600); return invoiceLink(o, body); },
  "GET invoice": async ({ q }) => ({ file: await invoiceFile(q.k) }),

  /* ------------------------------------------------------- Pi's steps */
  "POST payments/approve": async ({ user, body }) => approvePayment({ paymentId: body.paymentId, user }),
  "POST payments/complete": async ({ user, body }) => finalizePayment({ paymentId: body.paymentId, txid: body.txid, user }),
  /** Pi reported a payment that was never finished: with a transaction it is completed, without one it is cancelled. */
  "POST payments/incomplete": async ({ user, body }) => {
    const p = await getPayment(body.paymentId); if (p.user_uid !== user.uid) throw new HttpError(403, "This payment belongs to another account."); const s = p.status || {}; if (s.cancelled || s.user_cancelled) return { ok: true, action: "already_cancelled" };
    if (s.developer_completed || (p.transaction && p.transaction.txid) || (typeof body.txid === "string" && body.txid) || (await endPayment(body.paymentId))) return { ok: true, action: "completed", order: (await finalizePayment({ paymentId: body.paymentId, txid: body.txid, user })).order }; return { ok: true, action: "cancelled" };
  },

  /* -------------------------------------------------------- the owner */
  "GET owner/orders": async ({ q }) => { const r = await db.ordersPage({ status: clean(q.status, 20), q: clean(q.q, 60).toLowerCase(), before: Number(q.before) || null, limit: 50 }); return { orders: await Promise.all(r.orders.map(forOwner)), more: r.more, counts: await db.counts(), refunds: refundsOpen(), invoices: await db.storeState() }; },
  /** { orderId, status, note, carrier, tracking, updatedAt: of the order as the page shows it } */
  "POST owner/status": async ({ env, body }) => {
    const note = clean(body.note, 300), was = await loadOrder(body.orderId); if (was && was.status === "shipped" && body.status === "cancelled" && !note) throw new HttpError(400, "It is on its way already. Write why it is cancelled.");
    const r = await db.setStatus(clean(body.orderId, 20), String(body.status), note, body.tracking ? { carrier: clean(body.carrier, 60), number: clean(body.tracking, 60) } : null, Number(body.updatedAt));
    if (r.problem) throw new HttpError(r.problem === "none" ? 404 : 409, { none: "Order not found.", stale: "The order has changed. Please refresh the page.", step: "This order cannot be given this status now." }[r.problem]); await told(env, "status", publicOrder(r.order), "status:" + r.order.id); return { order: await forOwner(r.order) };
  },
  "POST owner/invoice": async ({ body }) => { const o = await loadOrder(clean(body.orderId, 20)); if (!o) throw new HttpError(404, "Order not found."); return invoiceLink(o, body); },
  /** The store's name, address, phone, own address on the net, registration number and logo, as the merchant wrote them. */
  "GET owner/store": async () => storeForOwner(),
  /** Saved, not approved: it changes no invoice yet. */
  "POST owner/store": async ({ body }) => saveDetails(body),
  "POST owner/store/preview": async ({ body }) => previewLink(body),
  "POST owner/store/approve": async ({ body }) => approveDetails(body.version),
  "POST owner/close": async ({ body }) => ({ order: await forOwner(await closeUnconfirmed(body.orderId)) }),
  "POST owner/restock": async ({ body }) => { if (!(await db.restock(clean(body.orderId, 20)))) throw new HttpError(409, "The pieces of this order cannot be put back in stock."); return { ok: true }; },
  "GET owner/refund": async ({ q }) => ({ open: refundsOpen(), transfer: seen(await checkTransfer(await loadTransfer(q.id))) }),
  "POST owner/refund": async ({ body }) => { const r = await createRefund(body); return { status: r.existing ? 200 : 201, existing: r.existing, transfer: seen(r.transfer) }; },
  /** Gifts in Pi. Approving, sending and cancelling one goes by the refund routes below, with its id. */
  "GET owner/gifts": async () => gifts(),
  "POST owner/gift": async ({ env, user, body }) => { const r = await createGift({ env, user, body }); return { status: r.existing ? 200 : 201, existing: r.existing, transfer: seen(r.transfer) }; },
  "POST owner/refund/approve": async ({ body }) => approveRefund(body.id),
  "POST owner/refund/send": async ({ body }) => { const r = await sendRefund(body.id, body.xdr); return { ...r, transfer: seen(r.transfer) }; },
  "POST owner/refund/cancel": async ({ body }) => ({ transfer: seen(await cancelRefund(body.id)) }),
};
const OPEN = new Set(["GET config", "GET rate", "POST cart", "GET invoice"]);

/** Answers /api/pi/* and Pi's domain check. null: the address is the template's own. */
export async function checkoutFetch(request, env) {
  const url = new URL(request.url);
  if (url.pathname === "/validation-key.txt") return env.PI_VALIDATION_KEY ? new Response(env.PI_VALIDATION_KEY, { headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } }) : new Response("Not found", { status: 404 });
  if (!url.pathname.startsWith("/api/pi/")) return null; const name = request.method + " " + url.pathname.slice(8), run = Object.hasOwn(ROUTES, name) ? ROUTES[name] : null; if (!run) return json(404, { error: "Not found" });
  try {
    let body = {}; if (request.method === "POST") { const text = await request.text(); if (text.length > (name === "POST owner/store" ? 400000 : 65536)) throw new HttpError(413, "The request is too large."); try { body = JSON.parse(text || "{}"); } catch { throw new HttpError(400, "Invalid JSON"); } if (!body || typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, "Invalid JSON"); }
    const user = OPEN.has(name) ? null : name.includes(" owner/") ? await requireOwner(request) : await getUser(request), { status = 200, file, ...answer } = await run({ env, request, user, body, q: Object.fromEntries(url.searchParams) });
    if (file) return new Response(file.bytes, { headers: { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${file.name}"`, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" } }); return json(status, answer);
  } catch (e) { if (e && e.expose) return json(e.status || 400, { error: e.message }); console.error("Unexpected error:", e); return json(500, { error: "Server error. Please try again." }); }
}
/** Once an hour, from the template's own scheduled(). */
export async function checkoutScheduled() { for (const work of [hourly, checkOpen]) await work().catch((e) => console.error("Hourly work:", e.message)); }

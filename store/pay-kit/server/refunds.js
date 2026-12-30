import { env } from "cloudflare:workers";
import { db } from "./db.js";
import { HttpError, chainOf, cleanMultiline, newId, refundsOpen, told, units } from "./core.js";
import * as payout from "./payout.js";
import { loadOrder } from "./pay.js";
import { publicOrder } from "./orders.js";

/*
  Refunds, whole or in part: Pi's App-to-User payment, from the app's wallet to the uid that paid. See payout.js.
    1. create    one waiting refund is written here (who, how much, why) and at Pi
    2. approve   the server builds the transaction; the owner's own device signs it on sign.html
    3. send      the signed transaction is checked and handed to Pi's public network
    4. arrived   only when that network shows it, and Pi has recorded it as completed
  The server never has a wallet key. No wallet address reaches the owner's page.
*/
const ID = /^R-[0-9A-F]{10}$/, CLOCKS_MS = 10 * 60 * 1000;      // the network's clock and the store's may differ
const CLOSED = "Refunds are closed on this network.";
const NO_WALLET = { no_wallet: "Pi has not linked an outgoing wallet to this app yet. Nothing was sent.", another_waiting: "Another refund is waiting. Finish it or cancel it first.", another_recording: "Pi is still recording an earlier refund. Please try again in a while.", made_elsewhere: "This app has an unfinished payment that was made outside the store. Nothing was sent." };

/** What was paid for an order, one line for each payment, and what is left to give back. */
export function refundable(o) {
  const back = (txid) => (o.refunds || []).filter((r) => r.payment === txid).reduce((n, r) => n + units(r.amount), 0n);
  return [...(o.txid ? [{ payment: o.txid, paid: o.total, second: false }] : []), ...(o.extraPayments || []).map((x) => ({ payment: x.txid, paid: x.amount, second: true }))]
    .map((p) => ({ ...p, left: Number(units(p.paid) - back(p.payment)) / 1e7, open: p.second || ["delivered", "cancelled"].includes(o.status) }));
}
function readAmount(v) {
  const text = typeof v === "number" ? v.toFixed(7).replace(/\.?0+$/, "") : String(v == null ? "" : v).trim(); if (!/^\d{1,9}(\.\d{1,7})?$/.test(text)) throw new HttpError(400, "Write the amount as a number, with 7 decimals at most.");
  if (!(Number(text) > 0)) throw new HttpError(400, "The amount must be above 0."); return Number(text);
}
/** No wallet address, and nothing that only the server needs. */
export const seen = ({ to, from, hash, seq, earlier, key, uid, ...t }) => ({ ...t, unsure: !!(earlier && earlier.length) });
export async function loadTransfer(id) { const t = ID.test(String(id || "")) ? await db.transfer(id) : null; if (!t) throw new HttpError(404, "Refund not found."); return t; }

/** body: { key: a new uuid for each press, orderId, payment, amount, message } */
export async function createRefund(body) {
  if (!refundsOpen()) throw new HttpError(403, CLOSED); const key = String(body.key || ""); if (!/^[0-9a-f-]{36}$/.test(key)) throw new HttpError(400, "Please open the window again.");
  const amount = readAmount(body.amount), o = await loadOrder(body.orderId); if (!o) throw new HttpError(404, "Order not found."); if (!refundable(o).some((p) => p.payment === body.payment)) throw new HttpError(409, "This order has no such payment to refund.");
  const now = Date.now(), r = await db.createTransfer({ id: newId("R-"), key, kind: "refund", uid: o.uid, username: o.username, orderId: o.id, payment: body.payment, amount, message: cleanMultiline(body.message, 300), from: null, to: null, status: "waiting", createdAt: now, updatedAt: now });
  if (r.problem) throw new HttpError(409, { step: "The refund opens after the delivery, or after the order is cancelled.", above: "The refund is more than what is left of this payment.", changed: "Please open the window again." }[r.problem]);
  return { ...r, transfer: await openAtPi(r.transfer) };
}
/** Written down at Pi, once. One that Pi refuses is closed with Pi's reason, and nothing was sent. */
export async function openAtPi(t) {
  if (t.paymentId || t.status !== "waiting") return t;
  const statusOf = async (id) => { const x = ID.test(String(id)) ? await db.transfer(id) : null; return x && (x.status === "waiting" && x.sent ? "sent" : x.status); };
  const p = await payout.open(t, statusOf); return (await db.patchTransfer(t.id, p.reason ? { status: "cancelled", reason: p.reason, why: NO_WALLET[p.reason] || "Pi did not take it now. Nothing was sent." } : p)) || loadTransfer(t.id);
}

const SIGNED = "It was signed a few minutes ago and Pi's network has not confirmed it yet. Wait 6 minutes, then try again.";
const UNSURE = "The app's wallet sent something after this was signed, and Pi's network does not show yet whether it was this. So that nothing is paid twice, it can be signed again one hour after signing.";
const NOT_WAITING = "This refund is not waiting any more.";
/**
 * The ready transaction, for the owner's device to sign. It cannot be paid twice: two of them carry the same number of the app's wallet, and the network takes each number once.
 * After one was handed over and not clearly refused, no other is prepared until the network itself has passed its time and does not have it (isOver in payout.js).
 */
export async function approveRefund(id) {
  if (!refundsOpen()) throw new HttpError(403, CLOSED); let t = await openAtPi(await checkTransfer(await loadTransfer(id)));
  const number = t.from && (await payout.nextNumber(t)); t = await checkTransfer(t); if (t.status !== "waiting" || t.sent || !t.paymentId) throw new HttpError(409, NOT_WAITING);
  if (!(await payout.isOver(t, number))) throw new HttpError(409, payout.sameNumber(t, number) ? SIGNED : UNSURE);
  const { hash, expires, seq, ...ready } = await payout.build(t, number);
  if (!(await db.patchTransfer(t.id, { hash, expires, seq, fee: ready.fee, askedAt: null, earlier: payout.sameNumber(t, number) ? payout.unsettled(t) : [] }, { askedAt: t.askedAt }))) throw new HttpError(409, SIGNED); return ready;
}
/** The signed transaction goes to Pi's public network. -> { transfer, refused } */
export async function sendRefund(id, xdr) {
  if (!refundsOpen()) throw new HttpError(403, CLOSED); let t = await checkTransfer(await loadTransfer(id)); if (t.status === "arrived") return { transfer: t }; if (t.status !== "waiting" || t.sent || !t.paymentId) throw new HttpError(409, NOT_WAITING);
  const signed = payout.checkSigned(t, xdr), before = t.askedAt || null, askedAt = Math.max(Date.now(), (before || 0) + 1);      // each handing over has a mark of its own
  if (!(await db.patchTransfer(t.id, { askedAt }, { askedAt: before, hash: t.hash }))) throw new HttpError(409, NOT_WAITING); const refused = await payout.send(signed);
  t = (await checkTransfer(await loadTransfer(id)).catch(() => null)) || (await loadTransfer(id));
  if (refused && t.status === "waiting" && !t.sent) return { transfer: (refused !== "tx_bad_seq" && (await db.patchTransfer(t.id, { askedAt: before }, { askedAt }))) || (await loadTransfer(id)), refused };      // it can be cancelled at once; a used number proves nothing, it may be this one's own
  return { transfer: t };
}

/** Asked every time, before anything the address answers is believed: it must be this deployment's own network. */
async function assertOwnNetwork() {
  let name = null; try { const res = await fetch(chainOf().horizon + "/"); if (res.ok) name = (await res.json()).network_passphrase; } catch (e) { console.error("Pi public network:", e.message); }
  if (!name) throw new HttpError(502, "Pi's public network did not answer. Please try again."); if (name !== chainOf().name) throw new HttpError(502, "The public network that answered is not this store's network. Nothing was confirmed.");
}
const sinceOf = (t) => t.createdAt - CLOCKS_MS;
/** The payments that reached this address since a moment, newest first. */
async function paymentsTo(address, since) {
  const found = [], first = `${chainOf().horizon}/accounts/${address}/payments?order=desc&limit=100&include_failed=true`; let url = first;
  for (let page = 0; page < 5 && url; page++) {
    let res, data; try { res = await fetch(url); if (res.status === 404) return found; data = await res.json(); } catch (e) { console.error("Pi public network:", e.message); }
    const list = res && res.ok && data && data._embedded && data._embedded.records; if (!Array.isArray(list)) throw new HttpError(502, "Pi's public network did not answer. Please try again.");
    for (const p of list) { if (Date.parse(p.created_at) < since) return found; found.push(p); } const last = list.length === 100 && list[99].paging_token; url = last ? first + "&cursor=" + encodeURIComponent(last) : null;
  }
  return found;
}
const isThis = (t, p) => p.type === "payment" && p.asset_type === "native" && p.from === t.from && p.to === t.to && /^\d+\.\d{7}$/.test(p.amount || "") && BigInt(p.amount.replace(".", "")) === units(t.amount) && Date.parse(p.created_at) >= sinceOf(t) && /^[0-9a-f]{64}$/.test(p.transaction_hash || "");

/** The network shows it. Arrived once Pi has recorded it too; until then it waits with the mark "sent". */
async function arrived(t, txid, at) {
  if (!(await payout.complete(t, txid)) && t.status === "waiting") return (await db.patchTransfer(t.id, { sent: txid })) || loadTransfer(t.id);
  const r = await db.confirmTransfer(t.id, txid, at); if (r.changed) await (t.kind === "gift" ? told(env, "gift", { id: t.id, person: t.person, amount: t.amount, message: t.message, txid }, "gift:" + t.id) : told(env, "refunded", publicOrder(r.order), "refunded:" + t.id)); return r.transfer && r.transfer.status === "arrived" && r.transfer.txid === txid ? r.transfer : null;
}
/** Asks the public network about one refund, and records what it says. */
export async function checkTransfer(t) {
  if (t.status === "arrived" || !t.to || !t.paymentId) return t; await assertOwnNetwork();
  const own = await payout.handedOver(t); if (own) return (await arrived(t, own.hash, own.at)) || t; const list = (await paymentsTo(t.to, sinceOf(t))).filter((p) => isThis(t, p)).reverse();
  for (const p of list) if (p.transaction_successful === true && (await payout.isPaidBy(t, p.transaction_hash))) { const done = await arrived(t, p.transaction_hash, Date.parse(p.created_at)); if (done) return done; }
  const failed = list.some((p) => p.transaction_successful === false); return failed !== !!t.failed && t.status === "waiting" ? (await db.patchTransfer(t.id, { failed })) || t : t;
}
/** Cancelled only when the public network does not show it. One that was sent is recorded as arrived instead. */
export async function cancelRefund(id) {
  const t = await checkTransfer(await loadTransfer(id)); if (t.status === "waiting" && t.sent) throw new HttpError(409, "It was already sent. Pi is still recording it."); if (t.status !== "waiting") return t;
  if (!(await payout.isOver(t))) throw new HttpError(409, "It was signed, and Pi's network has not shown the result yet. So that nothing is paid twice, it can be cancelled one hour after signing.");
  const done = await db.patchTransfer(t.id, { status: "cancelled" }, { askedAt: t.askedAt, sent: null }); if (!done) { const now = await loadTransfer(id); if (now.status === "waiting") throw new HttpError(409, "It was sent at this moment. Please look at it again."); return now; }
  if (done.paymentId && !(await payout.cancel(done.paymentId).catch((e) => console.error("Refund cancel:", e.message)))) console.error("Refund: Pi has not cancelled it yet"); return done;
}
/** The hourly timer. */
export async function checkOpen() { for (const t of await db.openTransfers(10)) await checkTransfer(t).catch((e) => console.error("Refund check:", e.message)); }

import { DurableObject } from "cloudflare:workers";
import { AGAIN, FRESH, VALID, nextRate } from "./rate.js";
import { askWaiting, retell } from "./pay.js";
import { isRefunded } from "./orders.js";
import { canWrite, invoicePdf } from "./invoice-pdf.js";
import { SETTINGS } from "../store.settings.js";

const MINUTE = 60000, DAY = 86400000, units = (n) => Math.round(Number(n) * 1e7);
/** When Pi is asked about the open payment of an order: 2 minutes after it was approved, then every 5 minutes in its first hour, then every hour until it is paid or ended. */
export function nextAsk(o) {
  if (o.status !== "awaiting_payment" || !o.paymentId) return null;
  const start = ((o.asked || []).find((x) => x.paymentId === o.paymentId) || {}).at || o.quotedAt || o.createdAt, last = o.piAsked || 0;
  return last < start ? start + 2 * MINUTE : last + (last - start < 60 * MINUTE ? 5 : 60) * MINUTE;
}

/**
 * Orders, payments, stock and refunds: one SQLite-backed Durable Object per deployment. Every step of money is looked at and written in one step,
 * so two requests at the same moment can never sell one piece twice, count a payment twice or give back more than was paid.
 * (Not KV: it is eventually consistent, so an order could look unpaid after its payment.)
 */
export class CheckoutDB extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env); this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL, exp INTEGER);
      CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY, uid TEXT NOT NULL, status TEXT NOT NULL, created INTEGER NOT NULL, flag INTEGER NOT NULL, words TEXT NOT NULL, v TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS orders_uid ON orders (uid, created); CREATE INDEX IF NOT EXISTS orders_status ON orders (status, created);
      CREATE TABLE IF NOT EXISTS holds (order_id TEXT NOT NULL, product_id TEXT NOT NULL, qty INTEGER NOT NULL, exp INTEGER NOT NULL, PRIMARY KEY (order_id, product_id));
      CREATE TABLE IF NOT EXISTS transfers (id TEXT PRIMARY KEY, press TEXT NOT NULL UNIQUE, order_id TEXT NOT NULL, status TEXT NOT NULL, created INTEGER NOT NULL, v TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS transfers_order ON transfers (order_id); CREATE INDEX IF NOT EXISTS transfers_status ON transfers (status, created);
      CREATE TABLE IF NOT EXISTS transfer_tx (tx TEXT PRIMARY KEY, id TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS invoices (n INTEGER PRIMARY KEY AUTOINCREMENT, order_id TEXT NOT NULL UNIQUE, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS invoices_waiting (n INTEGER PRIMARY KEY AUTOINCREMENT, order_id TEXT NOT NULL UNIQUE);
      CREATE TABLE IF NOT EXISTS closed (payment_id TEXT PRIMARY KEY, order_id TEXT NOT NULL, uid TEXT NOT NULL, at INTEGER NOT NULL, asked INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS untold (k TEXT PRIMARY KEY, what TEXT NOT NULL, id TEXT NOT NULL, next INTEGER NOT NULL, tries INTEGER NOT NULL);
    `);
  }
  _one(f) { return this.ctx.storage.transactionSync(f); }
  _rows(q, ...a) { return this.sql.exec(q, ...a).toArray(); }

  /* ------------------------------------------------------- small things */
  _get(k) { const [r] = this._rows("SELECT v, exp FROM kv WHERE k = ?", k); return r && (r.exp == null || r.exp > Date.now()) ? JSON.parse(r.v) : null; }
  _set(k, v, exp = null) { this.sql.exec("INSERT INTO kv (k, v, exp) VALUES (?, ?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v, exp = excluded.exp", k, JSON.stringify(v), exp); }
  get(k) { return this._get(k); }
  set(k, v) { this._set(k, v); }
  keep(k, v, ms) { this._set(k, v, Date.now() + ms); }
  del(k) { this.sql.exec("DELETE FROM kv WHERE k = ?", k); }
  /** A counter that starts again after some seconds. Past the limit nothing is written. */
  count(k, limit, seconds) {
    return this._one(() => { const now = Date.now(), [r] = this._rows("SELECT v, exp FROM kv WHERE k = ? AND exp > ?", k, now), n = r ? Number(r.v) : 0; if (n >= limit) return limit + 1; this._set(k, n + 1, r ? r.exp : now + seconds * 1000); return n + 1; });
  }
  tidy() { const now = Date.now(); this.sql.exec("DELETE FROM kv WHERE exp <= ?", now); this.sql.exec("DELETE FROM holds WHERE exp <= ?", now); }

  /* ------------------------------------------------ the price of Pi, one for the whole store */
  /** Asked for only when somebody needs it, once for all who ask together. Nobody gets one of more than 10 seconds. */
  async piRate(quick = false) {
    const p = (this._pi = this._pi || { now: this._get("pi:trying") ? null : this._get("pi:rate"), good: this._get("pi:rate"), trying: this._get("pi:trying"), saved: (this._get("pi:rate") || {}).at || 0, asked: 0, asking: null, since: 0 });
    const age = () => (p.now ? Date.now() - p.now.at : Infinity);
    if (!p.asking && age() >= FRESH && Date.now() - p.asked >= AGAIN) {
      p.asked = Date.now();
      p.asking = nextRate(p.now, p.good, p.trying, p.since).then(({ rate: r, trying, since }) => {
        if (r) p.since = since;
        if (trying) { p.now = null; p.trying = trying; this._set("pi:trying", trying); }
        else if (r) { const waited = !!p.trying; if (waited) { p.trying = null; this.del("pi:trying"); } p.now = p.good = r; if (waited || r.at - p.saved >= MINUTE) { p.saved = r.at; this._set("pi:rate", r); } }
      }).catch((e) => console.error("Pi price:", e.message)).finally(() => { p.asking = null; }); this.ctx.waitUntil(p.asking);
    }
    if (p.asking && !quick) await (age() < VALID - 1600 ? Promise.race([p.asking, new Promise((r) => setTimeout(r, 1500))]) : p.asking); return age() <= VALID ? p.now : null;
  }

  /* ------------------------------------------------------------- orders */
  _order(id) { const [r] = this._rows("SELECT v FROM orders WHERE id = ?", id); return r ? JSON.parse(r.v) : null; }
  /** Every change after the payment gives a later updatedAt, never the same twice, so a page can tell that what it shows is old. */
  _save(o) {
    if (o.status !== "awaiting_payment") o.updatedAt = Math.max(Date.now(), ((this._order(o.id) || {}).updatedAt || 0) + 1);
    const flag = o.refundNeeded || (o.status === "awaiting_payment" && o.moneySent) ? 1 : 0;
    this.sql.exec("INSERT INTO orders (id, uid, status, created, flag, words, v) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET status = excluded.status, flag = excluded.flag, words = excluded.words, v = excluded.v",
      o.id, o.uid, isRefunded(o) ? "refunded" : o.status, o.createdAt, flag, [o.id, o.username, o.uid, (o.invoice || {}).no].filter(Boolean).join("\n").toLowerCase(), JSON.stringify(o)); return o;
  }
  _say(o, status, note, by) { (o.history = o.history || []).push({ status, at: Date.now(), note, by }); }
  order(id) { return this._order(id); }
  addOrder(o) { this._save(o); }
  ordersOf(uid, limit = 100) { return this._rows("SELECT v FROM orders WHERE uid = ? ORDER BY created DESC LIMIT ?", uid, limit).map((r) => JSON.parse(r.v)); }
  unpaidOf(uid) { return this._rows("SELECT v FROM orders WHERE uid = ? AND status = 'awaiting_payment' ORDER BY created DESC", uid).map((r) => JSON.parse(r.v)); }
  /** For the owner. status: one of them, "back" for money that has to go back or is not confirmed, or "" for all. before: created of the last one seen. */
  ordersPage({ status = "", q = "", before = null, limit = 50 } = {}) {
    const where = ["created < ?"], a = [before || 1e15]; if (status === "back") where.push("flag = 1"); else if (status) { where.push("status = ?"); a.push(status); } if (q) { where.push("instr(words, ?) > 0"); a.push(q); }
    const list = this._rows(`SELECT v FROM orders WHERE ${where.join(" AND ")} ORDER BY created DESC LIMIT ?`, ...a, limit + 1).map((r) => JSON.parse(r.v)); return { orders: list.slice(0, limit), more: list.length > limit };
  }
  counts() { return { ...Object.fromEntries(this._rows("SELECT status, COUNT(*) AS n FROM orders GROUP BY status").map((r) => [r.status, r.n])), back: this._rows("SELECT COUNT(*) AS n FROM orders WHERE flag = 1")[0].n }; }

  /** Changes some fields only while the order waits for payment. was: what the caller read before; if any of it changed since, nothing is written. */
  patchUnpaid(id, patch, was = {}) {
    return this._one(() => {
      const o = this._order(id); if (!o || o.status !== "awaiting_payment" || Object.keys(was).some((k) => (o[k] ?? null) !== (was[k] ?? null))) return null;
      this._save(Object.assign(o, patch)); if (patch.paymentId) this.wakeToAsk(); return o;
    });
  }
  /** Money was sent and Pi has not confirmed it: the pieces stay kept until Pi answers or a person closes the order. */
  moneySent(id, { paymentId, txid }, items) {
    const now = Date.now(), o = this._order(id); if (o && o.status === "cancelled" && !o.txid) this._askLater(o, paymentId); if (!o || o.status !== "awaiting_payment") return null;
    if (items.length) this.hold(id, items, 1e13); return this.patchUnpaid(id, { moneySent: { at: (o.moneySent || {}).at || now, asked: now, paymentId, txid } });
  }

  _open() { return this._rows("SELECT v FROM orders WHERE status = 'awaiting_payment'").map((r) => JSON.parse(r.v)).map((o) => ({ o, at: nextAsk(o) })).filter((x) => x.at !== null).sort((a, b) => a.at - b.at); }
  /** The orders whose time to ask Pi has come, marked as asked now. */
  waitingToAsk(count) { return this._one(() => { const now = Date.now(); return this._open().filter((x) => x.at <= now).slice(0, count).map(({ o }) => { this._save({ ...o, piAsked: now }); return { id: o.id, uid: o.uid, status: o.status, moneySent: !!o.moneySent, paymentId: o.paymentId, createdAt: o.createdAt }; }); }); }
  /** Without an open payment, or news to tell again, there is no alarm, so it costs nothing. */
  wakeToAsk() { const [x] = this._open(), [u] = this._rows("SELECT next FROM untold ORDER BY next LIMIT 1"), at = Math.min(x ? x.at : Infinity, u ? u.next : Infinity); if (at < Infinity) this.ctx.waitUntil(this.ctx.storage.setAlarm(Math.max(Date.now(), at))); return at < Infinity ? at : null; }
  async alarm() { for (const work of [askWaiting, retell]) try { await work(); } catch (e) { console.error("Payments:", e.message); } this.wakeToAsk(); }
  /** News for the template, written in the same step as the change itself, so a lost connection never loses it. */
  _tell(what, id, of = id) { this.sql.exec("INSERT INTO untold (k, what, id, next, tries) VALUES (?, ?, ?, ?, 0) ON CONFLICT (k) DO UPDATE SET next = excluded.next, tries = 0", what + ":" + of, what, id, Date.now() + 2 * MINUTE); }
  toldDone(k) { this.sql.exec("DELETE FROM untold WHERE k = ?", k); }
  untold(count) { return this._one(() => { const now = Date.now(), l = this._rows("SELECT * FROM untold WHERE next <= ? ORDER BY next LIMIT ?", now, count); for (const x of l) this.sql.exec("UPDATE untold SET tries = tries + 1, next = ? WHERE k = ?", now + Math.min(60, 2 ** (x.tries + 1)) * MINUTE, x.k); return l; }); }
  /** prefix: the first part of the ids of its lines. An order with several of the template's bills goes as far as the slowest of them. */
  follow(prefix, status) {
    if (status === "cancelled" && /^[a-f0-9]{24}-$/.test(prefix)) return this._one(() => { const [r] = this._rows("SELECT v FROM orders WHERE status IN ('paid', 'processing') AND instr(v, ?) > 0 LIMIT 1", '"id":"' + prefix), o = r && JSON.parse(r.v); if (!o || !o.items.every((i) => i.id.startsWith(prefix))) return null; o.status = "cancelled"; this._say(o, "cancelled", "", "store"); this._owed(o); return this._save(o); });      // an order with several bills: only a person cancels it
    const steps = ["paid", "processing", "shipped", "delivered"], to = steps.indexOf(status); if (to < 1 || !/^[a-f0-9]{24}-$/.test(prefix)) return null;
    return this._one(() => {
      const [r] = this._rows("SELECT v FROM orders WHERE status IN ('paid', 'processing', 'shipped') AND instr(v, ?) > 0 LIMIT 1", '"id":"' + prefix); if (!r) return null; const o = JSON.parse(r.v), all = [...new Set(o.items.map((i) => i.id.slice(0, 25)))];
      o.sites = { ...o.sites, [prefix]: to }; const least = Math.min(...all.map((p) => o.sites[p] || 0)); if (least <= steps.indexOf(o.status)) return this._save(o); o.status = steps[least]; this._say(o, o.status, "", "store"); this._owed(o); return this._save(o);
    });
  }
  /** Orders older than a day that never had a payment. They end without asking anybody. */
  endOld(ms) { const now = Date.now(); for (const r of this._rows("SELECT v FROM orders WHERE status = 'awaiting_payment' AND created < ? LIMIT 200", now - ms)) { const o = JSON.parse(r.v); if (!o.paymentId) this.cancelUnpaid(o.id, "Not paid within 24 hours", "system"); } }

  /* Orders that ended after a payment was started for them: Pi is still asked, once a day for 90 days, so money that shows up later is marked for a refund. */
  _askLater(o, paymentId) { const now = Date.now(); this.sql.exec("INSERT OR IGNORE INTO closed (payment_id, order_id, uid, at, asked) VALUES (?, ?, ?, ?, ?)", paymentId, o.id, o.uid, now, now); }
  closedToAsk(count) {
    return this._one(() => {
      const now = Date.now(); this.sql.exec("DELETE FROM closed WHERE at < ? OR order_id IN (SELECT id FROM orders WHERE json_extract(v, '$.txid') IS NOT NULL)", now - 90 * DAY);
      const due = this._rows("SELECT * FROM closed WHERE asked < ? ORDER BY asked LIMIT ?", now - DAY + 30 * MINUTE, count); for (const x of due) this.sql.exec("UPDATE closed SET asked = ? WHERE payment_id = ?", now, x.payment_id); return due.map((x) => ({ id: x.order_id, uid: x.uid, paymentId: x.payment_id }));
    });
  }
  closedDone(paymentId) { this.sql.exec("DELETE FROM closed WHERE payment_id = ?", paymentId); }

  /** Only while it still waits for payment. Money that was sent for it: only a person ends it. */
  cancelUnpaid(id, note, by) {
    return this._one(() => {
      const o = this._order(id); if (!o) return { changed: false, order: null }; if (o.status !== "awaiting_payment" || (o.moneySent && by === "system")) return { changed: false, order: o };
      o.status = "cancelled"; this._say(o, "cancelled", note, by); this._save(o); for (const p of new Set([o.paymentId, (o.moneySent || {}).paymentId])) if (p) this._askLater(o, p);
      this.sql.exec("DELETE FROM holds WHERE order_id = ?", id); return { changed: true, order: o };
    });
  }

  /* -------------------------------------------------------------- stock */
  _sold(id) { return Number(this._get("sold:" + id)) || 0; }
  sold(ids) { return Object.fromEntries(ids.map((id) => [id, this._sold(id)])); }
  _held(id, not) { return this._rows("SELECT COALESCE(SUM(qty), 0) AS n FROM holds WHERE product_id = ? AND order_id <> ? AND exp > ?", id, not, Date.now())[0].n; }
  /** Pieces kept for an order while it is being paid, before Pi lets the money go. */
  hold(orderId, items, ms) {
    return this._one(() => {
      for (const it of items) if (it.stock != null && this._sold(it.id) + this._held(it.id, orderId) + it.qty > it.stock) return { ok: false, id: it.id };
      for (const it of items) this.sql.exec("INSERT INTO holds (order_id, product_id, qty, exp) VALUES (?, ?, ?, ?) ON CONFLICT (order_id, product_id) DO UPDATE SET qty = excluded.qty, exp = excluded.exp", orderId, it.id, it.qty, Date.now() + ms); return { ok: true };
    });
  }

  /** The next number of this store, inside the step that writes "paid" or the merchant's approval: all of it is written or nothing, so no number is missing and none is given twice. */
  _invoice(o, at) {
    const d = this._get("store"); if (!d) { this.sql.exec("INSERT OR IGNORE INTO invoices_waiting (order_id) VALUES (?)", o.id); o.invoiceWaits = true; return; }      // the merchant has not approved the invoice yet
    this.sql.exec("INSERT INTO invoices (order_id, at) VALUES (?, ?)", o.id, at); const [{ n }] = this._rows("SELECT n FROM invoices WHERE order_id = ?", o.id), { name, address, phone, site, reg, logoId } = d;
    delete o.invoiceWaits; o.invoice = { no: `${SETTINGS.invoicePrefix || "INV"}-${String(n).padStart(6, "0")}`, at, seller: { name, address, phone, site, reg, ...(logoId ? { logoId } : {}) } };
  }
  /** approved: there are approved details. pending: something waits for approval. waiting: paid orders without an invoice yet. */
  storeState() { const has = (k) => this._rows("SELECT 1 FROM kv WHERE k = ?", k).length > 0; return { approved: has("store"), pending: has("store:draft"), waiting: this._rows("SELECT COUNT(*) AS n FROM invoices_waiting")[0].n }; }
  approveStore(version) {
    return this._one(() => {
      const d = this._get("store:draft"), was = this._get("store"); if (!d) return was && was.version === version ? { issued: 0 } : { problem: "stale" }; if (d.version !== version) return { problem: "stale" };      // pressed twice: approved already
      const now = Date.now(); this._set("store", { ...d, approvedAt: now }); if (d.logoId) this._set("logo:" + d.logoId, d.logo); this.del("store:draft");
      const list = this._rows("SELECT order_id FROM invoices_waiting ORDER BY n"); for (const x of list) { const o = this._order(x.order_id); this._invoice(o, now); this._save(o); } this.sql.exec("DELETE FROM invoices_waiting"); return { issued: list.length };
    });
  }
  canWrite(list) { return canWrite(list); }
  invoicePdf(what) { return invoicePdf(what); }

  /**
   * Records a payment that Pi has already completed. Safe to call twice: stock is counted once.
   * The order was cancelled meanwhile, or the piece was sold while Pi had not confirmed the money: the money did arrive, so it is marked for a refund.
   * A second, different payment for the same order is kept in extraPayments and marked for a refund too.
   * paid: the amounts in Pi as they were when this payment was approved. They count, whatever the order says now.
   */
  recordPayment(id, { paymentId, txid, network, amount, items = [], paid = null }) {
    return this._one(() => {
      const o = this._order(id); if (!o) return { changed: false, order: null }; const now = Date.now(), got = { paymentId, txid, network, paidAt: now };
      if (paid && (o.status === "awaiting_payment" || (o.status === "cancelled" && !o.txid))) Object.assign(o, paid);
      const own = (i) => this._rows("SELECT COALESCE(SUM(qty), 0) AS n FROM holds WHERE product_id = ? AND order_id = ?", i.id, id)[0].n;
      const gone = o.status === "awaiting_payment" && items.find((i) => i.stock != null && own(i) < i.qty && this._sold(i.id) + this._held(i.id, id) + i.qty > i.stock);
      if (gone) { Object.assign(o, got, { status: "cancelled", refundNeeded: true }); this._say(o, "cancelled", "The payment was confirmed late, after the item was sold: refund needed", "system"); }
      else if (o.status === "awaiting_payment") { Object.assign(o, got, { status: "paid" }); this._say(o, "paid", "Payment confirmed on Pi", "system"); this._invoice(o, now); for (const it of o.items) this._set("sold:" + it.id, this._sold(it.id) + it.qty); }
      else if (o.status === "cancelled" && !o.txid) { Object.assign(o, got, { refundNeeded: true }); this._say(o, "cancelled", "Payment arrived after the order was cancelled: refund needed", "system"); }
      else {
        const extra = o.extraPayments || []; if (o.paymentId === paymentId || extra.some((p) => p.paymentId === paymentId)) return { changed: false, order: o };
        o.extraPayments = [...extra, { paymentId, txid, network, amount, at: now }]; o.refundNeeded = true; this._say(o, o.status, "A second payment arrived for this order: refund needed", "system"); this._tell("paid", id, paymentId); return { changed: true, duplicate: true, order: this._save(o) };
      }
      delete o.moneySent; this._save(o); this._tell("paid", id, paymentId); this.sql.exec("DELETE FROM holds WHERE order_id = ?", id); return { changed: true, order: o };
    });
  }

  /** The store's own steps after the payment. seen: updatedAt of the order as the owner's page shows it. */
  setStatus(id, status, note, tracking, seen) {
    return this._one(() => {
      const o = this._order(id), next = o && (isRefunded(o) ? [] : { paid: ["processing", "shipped", "cancelled", ...(o.shipping ? [] : ["delivered"])], processing: ["shipped", "cancelled", ...(o.shipping ? [] : ["delivered"])], shipped: ["shipped", "processing", "delivered", "cancelled"], delivered: ["shipped"] }[o.status] || []);
      if (!o) return { problem: "none" }; if (seen !== o.updatedAt) return { problem: "stale", order: o }; if (!next.includes(status)) return { problem: "step", order: o };
      if (tracking) o.tracking = tracking; o.status = status; this._say(o, status, note, "store"); this._owed(o); this._tell("status", id); return { order: this._save(o) };
    });
  }

  /* ------------------------------------------------------------ refunds */
  _transfer(id) { const [r] = this._rows("SELECT v FROM transfers WHERE id = ?", id); return r ? JSON.parse(r.v) : null; }
  _saveTransfer(t) { this.sql.exec("INSERT INTO transfers (id, press, order_id, status, created, v) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET status = excluded.status, v = excluded.v", t.id, t.key, t.orderId, t.status, t.createdAt, JSON.stringify(t)); return t; }
  _transfersOf(orderId) { return this._rows("SELECT v FROM transfers WHERE order_id = ? ORDER BY created", orderId).map((r) => JSON.parse(r.v)); }
  transfer(id) { return this._transfer(id); }
  transfersOf(orderId) { return this._transfersOf(orderId); }
  /** Those that wait, and those cancelled in the last day: one of them may have been sent just before. */
  openTransfers(count) { return this._rows("SELECT v FROM transfers WHERE status = 'waiting' OR (status = 'cancelled' AND json_extract(v, '$.updatedAt') > ?) ORDER BY status DESC, created LIMIT ?", Date.now() - DAY, count).map((r) => JSON.parse(r.v)); }
  /** Money of a cancelled order, or of a second payment, that was not given back in full. */
  _owed(o) {
    const owes = (txid, paid) => units(paid) > (o.refunds || []).filter((r) => r.payment === txid).reduce((n, r) => n + units(r.amount), 0);
    o.refundNeeded = (o.status === "cancelled" && !!o.txid && owes(o.txid, o.total)) || (o.extraPayments || []).some((x) => owes(x.txid, x.amount));
  }
  /** Writes down one waiting refund. The same press gives the one that exists. Never above what was paid, with everything that waits or arrived counted. */
  createTransfer(t) {
    return this._one(() => {
      const [r] = this._rows("SELECT v FROM transfers WHERE press = ?", t.key), same = r && JSON.parse(r.v); if (same) return same.orderId === t.orderId && same.payment === t.payment && same.amount === t.amount ? { transfer: same, existing: true } : { problem: "changed" };
      const o = this._order(t.orderId), all = this._transfersOf(t.orderId).filter((x) => x.payment === t.payment && x.status !== "cancelled"), waiting = all.find((x) => x.status === "waiting" && x.amount === t.amount); if (waiting) return { transfer: waiting, existing: true };
      const paid = o.txid === t.payment ? o.total : ((o.extraPayments || []).find((x) => x.txid === t.payment) || { amount: 0 }).amount;
      if (o.txid === t.payment && !["delivered", "cancelled"].includes(o.status)) return { problem: "step" };
      if (all.reduce((n, x) => n + units(x.amount), 0) + units(t.amount) > units(paid)) return { problem: "above" }; return { transfer: this._saveTransfer(t), existing: false };
    });
  }
  /** Writes down one waiting gift. The same press gives the one that exists. It has no order, so no order changes with it. */
  createGift(t) {
    return this._one(() => { const [r] = this._rows("SELECT v FROM transfers WHERE press = ?", t.key), same = r && JSON.parse(r.v); if (same) return same.kind === "gift" && same.uid === t.uid && same.amount === t.amount ? { transfer: same, existing: true } : { problem: "changed" }; return { transfer: this._saveTransfer(t), existing: false }; });
  }
  gifts(count) { return this._rows("SELECT v FROM transfers WHERE order_id = '' ORDER BY created DESC LIMIT ?", count).map((r) => JSON.parse(r.v)); }
  /** Only while it waits. still: what the caller read before; if any of it changed since, nothing is written. */
  patchTransfer(id, patch, still = {}) {
    return this._one(() => { const t = this._transfer(id); if (!t || t.status !== "waiting" || Object.keys(still).some((k) => (t[k] ?? null) !== (still[k] ?? null))) return null; return this._saveTransfer(Object.assign(t, patch, { updatedAt: Date.now() })); });
  }
  /** The public network shows it. One transaction proves one refund only. */
  confirmTransfer(id, txid, at) {
    return this._one(() => {
      const t = this._transfer(id); if (!t || t.status === "arrived" || this._rows("SELECT 1 FROM transfer_tx WHERE tx = ?", txid).length) return { changed: false, transfer: t };
      this._saveTransfer(Object.assign(t, { status: "arrived", txid, arrivedAt: at, updatedAt: Date.now(), failed: false })); this.sql.exec("INSERT INTO transfer_tx (tx, id) VALUES (?, ?)", txid, id); this._tell(t.kind === "gift" ? "gift" : "refunded", t.kind === "gift" ? id : t.orderId, id); if (t.kind === "gift") return { changed: true, transfer: t };
      const o = this._order(t.orderId); o.refunds = [...(o.refunds || []), { id, payment: t.payment, amount: t.amount, message: t.message, at, txid, paymentId: t.paymentId }]; this._owed(o); this._say(o, o.status, "Refund arrived", "system"); return { changed: true, transfer: t, order: this._save(o) };
    });
  }
  /** The owner's own choice after a refund: the pieces can be sold again. Once for each order. */
  restock(id) {
    return this._one(() => {
      const o = this._order(id); if (!o || o.restocked || !(o.refunds || []).length || !(o.history || []).some((h) => h.status === "paid") || !(["delivered", "cancelled"].includes(o.status) || isRefunded(o))) return false;
      for (const it of o.items) this._set("sold:" + it.id, Math.max(0, this._sold(it.id) - it.qty)); o.restocked = true; this._save(o); return true;
    });
  }
}

import crypto from "node:crypto";
import { env } from "cloudflare:workers";
import { db } from "./db.js";
import { SETTINGS } from "../store.settings.js";
import { HttpError, clean, cleanMultiline } from "./core.js";
import { isOrderId } from "./orders.js";

/*
  The store's own details and the invoice of each paid order.
  The merchant fills the details in by hand, looks at a preview, and approves it once (owner's page). Kept in this store's database: "store:draft" until it is approved, then "store".
  Before the first approval no invoice is given; payments go on, and those orders get theirs, in the order they were paid, at the approval. A change waits as a draft and has to be approved too:
  until then new invoices go on with the approved details. An invoice that was given never changes: it keeps the details and the logo of its day.
  The numbers are given by the database (checkout-db.js): 1, 2, 3… in each store, never twice, never one missing.
*/
const LINK_MS = 10 * 60 * 1000, LOGO_MAX = 300000, pdf = () => env.CHECKOUT_DB.getByName("pdf");
/** The approved ones. Before that, only the name in store.settings.js. */
export async function storeDetails() { return (await db.get("store")) || { name: SETTINGS.storeName }; }
/** For the owner's page: what is written, approved or not. */
export async function storeForOwner() { const [draft, store, state] = await Promise.all([db.get("store:draft"), db.get("store"), db.storeState()]); return { store: draft || store || {}, ...state }; }
export async function saveDetails(body) {
  const d = { name: clean(body.name, 60), address: clean(cleanMultiline(body.address, 200), 200), phone: clean(body.phone, 40), site: clean(body.site, 120).replace(/^https?:\/\//i, "").replace(/\/+$/, "").toLowerCase(), reg: clean(body.reg, 60), logo: String(body.logo || "") };
  if (d.name.length < 2) throw new HttpError(400, "Write the store's name."); if (!/^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(d.site)) throw new HttpError(400, "Write the store's address like name.pinet.com."); if (d.address.length < 3) throw new HttpError(400, "Write the store's postal address: the city and the country at least.");
  const words = [d.name, d.address, d.phone, d.reg]; if (words.some((x) => /\S@\S+\.\S/.test(x))) throw new HttpError(400, "No email address is written on the invoice."); if (!(await pdf().canWrite(words))) throw new HttpError(400, "The invoice is written in Arabic or Latin letters only.");
  if (d.logo) { const m = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/.exec(d.logo), head = m && Buffer.from(m[2].slice(0, 16), "base64").toString("hex"); if (!m || d.logo.length > LOGO_MAX || !head.startsWith(m[1] === "png" ? "89504e470d0a1a0a" : "ffd8ff")) throw new HttpError(400, "The logo must be a PNG or JPEG picture, and small."); d.logoId = crypto.createHash("sha256").update(d.logo).digest("hex").slice(0, 32); }
  d.version = crypto.randomBytes(12).toString("hex"); await db.set("store:draft", d); return storeForOwner();
}
/** version: of the details the merchant was looking at, so nothing else is approved than what was seen. */
export async function approveDetails(version) { const r = await db.approveStore(String(version || "")); if (r.problem) throw new HttpError(409, "The details have changed. Please look at the preview again."); return { issued: r.issued, ...(await storeForOwner()) }; }

const how = ({ lang, tz }) => ({ lang: lang === "ar" ? "ar" : "en", tz: /^[A-Za-z0-9_+/-]{1,60}$/.test(tz || "") ? tz : "" });
async function link(what, no) { const k = crypto.randomBytes(24).toString("hex"); await db.keep("inv:" + k, what, LINK_MS); return { url: "/api/pi/invoice?k=" + k, no }; }
/** A link that opens this one invoice for ten minutes: a download cannot carry the sign-in with it. */
export async function invoiceLink(o, body) { if (!o.invoice) throw new HttpError(409, o.invoiceWaits ? "The invoice appears here once the store issues it." : "The invoice is there once the order is paid."); return link({ id: o.id, ...how(body) }, o.invoice.no); }
/** The same file as a real one, with a made-up order and the details that wait for approval. It takes no number. */
export async function previewLink(body) { const { store } = await storeForOwner(); if (!store.version || store.version !== body.version) throw new HttpError(409, "The details have changed. Please look at the preview again."); return link({ preview: store.version, ...how(body) }, "preview"); }
function sample(ar) {
  const at = Date.now(), zero = "0".repeat(64);
  return { id: "ORD-0000000000", username: "pioneer", status: "paid", usd: 25, total: 125, paidAt: at, txid: zero, paymentId: "0".repeat(24), invoice: { no: `${SETTINGS.invoicePrefix || "INV"}-000000`, at }, customer: { fullName: ar ? "اسم العميل" : "Customer name", address1: ar ? "عنوان العميل" : "Customer's address" }, shipping: { nameEn: "Delivery", nameAr: "توصيل", usd: 5, price: 25 }, items: [{ id: "x", name: ar ? "منتج للمعاينة" : "Sample item", qty: 2, usd: 10, lineTotal: 100 }] };
}
/** Drawn in an object of its own, not in the Worker (whose free plan allows only 10 ms of work) and not in the one that keeps the orders, which goes on answering. */
export async function invoiceFile(k) {
  const w = /^[0-9a-f]{48}$/.test(String(k)) ? await db.get("inv:" + k) : null, ended = () => new HttpError(410, "This link has ended. Please ask for the invoice again."); if (!w) throw ended(); const draw = (o, store, preview) => pdf().invoicePdf({ o, store, preview, lang: w.lang, tz: w.tz, network: env.NETWORK });
  if (w.preview) { const { store } = await storeForOwner(); if (store.version !== w.preview) throw ended(); return { bytes: await draw(sample(w.lang === "ar"), store, true), name: "preview.pdf" }; }
  const o = isOrderId(w.id) ? await db.order(w.id) : null; if (!o || !o.invoice) throw ended(); const { logoId, ...seller } = o.invoice.seller; return { bytes: await draw(o, { ...seller, logo: logoId ? await db.get("logo:" + logoId) : "" }, false), name: o.invoice.no.replace(/[^A-Za-z0-9-]/g, "") + ".pdf" };
}

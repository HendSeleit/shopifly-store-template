import crypto from "node:crypto";
import { db } from "./db.js";
import { SETTINGS } from "../store.settings.js";

export const PI_API_BASE = "https://api.minepi.com/v2";

/** This deployment's own Pi network. Testnet's address is in Pi's docs; Mainnet's answered as "Pi Network" on 2026-12-25, and both must give their name again before a refund is confirmed. */
const CHAINS = { testnet: { name: "Pi Testnet", horizon: "https://api.testnet.minepi.com" }, mainnet: { name: "Pi Network", horizon: "https://api.mainnet.minepi.com" } };
export function chainOf() { const c = CHAINS[process.env.NETWORK]; if (!c) throw new Error("NETWORK must be testnet or mainnet"); return c; }

export class HttpError extends Error { constructor(status, message) { super(message); this.status = status; this.expose = true; } }

/* ---------------------------------------------------------------- Pi API */
/** The Server API key of THIS deployment's own Pi app (Cloudflare secret PI_API_KEY). It never leaves the server. */
export function getApiKey() { const key = process.env.PI_API_KEY; if (!key) throw new Error("Set the PI_API_KEY secret on this Cloudflare Worker"); return key; }

export async function piRequest(path, { method = "GET", auth, body, wait } = {}) {
  const headers = { Authorization: auth }; if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(PI_API_BASE + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, ...(wait ? { signal: AbortSignal.timeout(wait) } : {}) });
  let data = null; try { data = await res.json(); } catch { /* empty body */ }
  return { ok: res.ok, status: res.status, data };
}

const tokenCache = new Map();
/** Who is asking, as Pi's own server says. Never what the browser says. */
export async function getUser(request) {
  const m = /^Bearer\s+(.+)$/i.exec(request.headers.get("authorization") || ""); if (!m) throw new HttpError(401, "Please sign in with Pi first.");
  const hit = tokenCache.get(m[1]); if (hit && hit.exp > Date.now()) return hit.user;
  const r = await piRequest("/me", { auth: "Bearer " + m[1], wait: 8000 }).catch((e) => { console.error("Pi sign-in:", e.message); return null; });
  if (!r || r.status >= 500 || r.status === 429) throw new HttpError(503, "Pi did not answer. Please try again.");
  if (!r.ok || !r.data || !r.data.uid) throw new HttpError(401, "Your Pi session expired. Please sign in again.");
  const user = { uid: r.data.uid, username: r.data.username || null };
  if (tokenCache.size > 500) tokenCache.clear(); tokenCache.set(m[1], { user, exp: Date.now() + 60_000 }); return user;
}

/** The owner: the Pi account named in the secret ADMIN_PI_USERNAME. Its uid is kept after the first time, because a uid belongs to one Pi app: a token of another app does not open anything here. */
export async function requireOwner(request) {
  const name = clean(process.env.ADMIN_PI_USERNAME, 60).replace(/^@/, "").toLowerCase(); if (!name) throw new HttpError(503, "ADMIN_PI_USERNAME is not set on this Cloudflare Worker.");
  const user = await getUser(request), app = process.env.PI_CLIENT_ID || ""; let kept = await db.get("owner"); if (kept && (kept.app !== app || kept.name !== name)) kept = null;
  if (kept ? kept.uid !== user.uid : String(user.username || "").toLowerCase() !== name) throw new HttpError(403, "This Pi account cannot open this page.");
  if (!kept) await db.set("owner", { name, uid: user.uid, app }); return user;
}

export async function getPayment(paymentId) {
  if (typeof paymentId !== "string" || !/^[A-Za-z0-9_-]{6,128}$/.test(paymentId)) throw new HttpError(400, "Invalid payment id");
  const r = await piRequest("/payments/" + encodeURIComponent(paymentId), { auth: "Key " + getApiKey() });
  if (!r.ok || !r.data) throw new HttpError(r.status === 404 ? 404 : 502, "Could not read the payment from Pi"); return r.data;
}

/* ------------------------------------------------------------- switches */
export const paymentsOpen = () => process.env.PAYMENTS_OPEN === "true";
export function assertPaymentsOpen() { if (!paymentsOpen()) throw new HttpError(403, "Payments are not open yet on this version of the store."); }
export const refundsOpen = () => process.env.REFUNDS_OPEN === "true";
export async function rateLimit(uid, action, limit, seconds) { if ((await db.count(`rl:${action}:${uid}`, limit, seconds)) > limit) throw new HttpError(429, "Too many requests. Please wait a little and try again."); }

/* -------------------------------------------------------------- helpers */
export const clean = (v, max = 200) => String(v == null ? "" : v).replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
export const cleanMultiline = (v, max = 2000) => String(v == null ? "" : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim().slice(0, max);
export const isEmail = (v) => /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z0-9-]{2,}$/.test(v) && v.length <= 254;
export const units = (n) => BigInt(Math.round(Number(n) * 1e7));      // Pi counts seven decimals
/** Exactly the same amount of Pi, to the last decimal. */
export const sameAmount = (a, b) => typeof a !== "boolean" && a != null && a !== "" && Number.isFinite(Number(a)) && units(a) === units(b);
export const newId = (prefix, bytes = 5) => prefix + crypto.randomBytes(bytes).toString("hex").toUpperCase();

/* --------------------------------------------------------------- prices */
/** TEST_PRICE_USD: one small price for every product and delivery, while the store is tried. Taking it away is the opening. A value that is not a plain number is a mistake, and nothing is sold with it. */
export function testPrice() {
  const v = process.env.TEST_PRICE_USD; if (v == null || v === "") return null;
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(v) || !(Number(v) > 0)) throw new HttpError(503, "TEST_PRICE_USD is not a price."); return Number(v);
}
const usdOk = (n) => typeof n === "number" && Number.isFinite(n) && n > 0 && n < 1e9 && Math.abs(n * 100 - Math.round(n * 100)) < 1e-6;
/** The products as the template's own database has them now, each with the price that is paid. */
export async function goods(env, ids) {
  const test = testPrice(), list = await SETTINGS.products(env, [...new Set(ids)]);
  return new Map((list || []).filter((p) => p && ids.includes(p.id) && (test != null || usdOk(p.usd))).map((p) => [p.id, { ...p, usd: test ?? p.usd, stock: Number.isInteger(p.stock) ? p.stock : null, shippable: p.shippable !== false }]));
}
/** In dollars. null: not decided yet. */
export function shippingPrice(opt, subtotal) { const test = testPrice(); if (test != null) return test; return opt.freeOver != null && subtotal >= opt.freeOver ? 0 : opt.usd ?? null; }
/** Nothing is sold on an old or a doubtful price of Pi. */
export async function rateNow() { const r = await db.piRate(); if (!r) throw new HttpError(503, "The Pi price is being updated. Please try again in a moment."); return r; }
/** The template may refuse an order as a whole, for example when only a part of one of its own bills is in it. items: [{ id, qty }] */
export async function checkWhole(env, items, customer) { const why = SETTINGS.check ? await SETTINGS.check(env, items.map(({ id, qty }) => ({ id, qty })), { countryCode: (customer && customer.countryCode) || "" }) : ""; if (why) throw new HttpError(409, why); }
/** News for the template. The database wrote it down in the same step as the money (untold in checkout-db.js), and it is taken away only after the template took it. What stays is told again by retell. */
export async function told(env, what, order, key) { try { await SETTINGS.onChange(env, what, order); } catch (e) { console.error("onChange:", what, e.message); if (key) await db.wakeToAsk().catch(() => {}); return false; } if (key) await db.toldDone(key).catch(() => {}); return true; }

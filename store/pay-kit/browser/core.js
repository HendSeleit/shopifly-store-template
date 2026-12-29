/*
  Shared by the customer's part and the owner's part: language, money, the server, and signing in with Pi.
  Every id of this package on the page starts with "pic-", and every class sits under .pic, so it does not meet the template's own.
*/
import { SERVER_WORDS } from "./words.js";

export const S = { lang: "ar", config: null, user: null, token: null, words: null };
export const $ = (id) => document.getElementById("pic-" + id);
/** English, Arabic. Another language: S.words = (english) => its translation (PiCheckout.words). Without one the English is shown. */
export const t = (en, ar) => (S.lang === "ar" ? ar : S.lang === "en" || !S.words ? en : S.words(en) || en);
export const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
export const money = (n) => "\u2066" + Number(n).toFixed(7).replace(/\.?0+$/, "") + " Pi\u2069";      // small amounts in full: 0.000001, never 1e-6
export const usdText = (n) => "\u2066$" + Number(n).toLocaleString("en-US", { minimumFractionDigits: Number.isInteger(Number(n)) ? 0 : 2, maximumFractionDigits: 2 }) + "\u2069";
export const when = (at) => new Date(at).toLocaleString(S.lang === "ar" ? "ar-EG-u-nu-latn" : S.lang + "-u-nu-latn", { dateStyle: "medium", timeStyle: "short" });

/** Each part keeps its own direction: an English street in an Arabic line does not move the commas and numbers around. */
export const addressHtml = (c, name = false) => [name && c.fullName, c.building, c.address1, c.address2, c.city, c.region, c.country, c.postal].filter(Boolean).map((x) => `<bdi>${esc(x)}</bdi>`).join(S.lang === "ar" ? "، " : ", ");

export const inPiBrowser = () => /PiBrowser/i.test(navigator.userAgent);
export const isPhone = () => /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);      // an iPad says it is a Mac

const box = (name) => ({
  get: (k) => { try { return JSON.parse(window[name].getItem("pic_" + k) || "null"); } catch { return null; } },
  set: (k, v) => { try { if (v == null) window[name].removeItem("pic_" + k); else window[name].setItem("pic_" + k, JSON.stringify(v)); } catch { /* a browser that keeps nothing */ } },
});
export const tab = box("sessionStorage"), device = box("localStorage");

/* ------------------------------------------------------------- the server */
const FAILED = () => t("This could not be completed. Please try again.", "تعذّر إكمال ذلك. يُرجى المحاولة مرة أخرى.");
/** The server's sentences are in English; the Arabic of each is in words.js. */
export function says(text) {
  for (const [en, ar] of SERVER_WORDS) { if (typeof en === "string" ? en === text : en.test(text)) return t(text, typeof en === "string" ? ar : text.replace(en, ar)); } return text;
}
/** Words made by this package or its server stay. What the browser says by itself ("Load failed") is never shown. */
export class Told extends Error { constructor(text, status) { super(text); this.status = status; } }
export const why = (e) => (e instanceof Told ? e.message : FAILED());

export async function api(path, { body, query, open } = {}) {
  if (!open && !S.token) throw new Told(t("Please sign in with Pi first.", "يُرجى تسجيل الدخول عبر Pi أولًا."), 401); const sentWith = S.token;
  let res; try { res = await fetch("/api/pi/" + path + (query ? "?" + new URLSearchParams(query) : ""), { method: body ? "POST" : "GET", cache: "no-store", headers: { ...(open ? {} : { Authorization: "Bearer " + sentWith }), ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined }); }
  catch { throw new Told(t("The connection was interrupted. Please check the internet and try again.", "انقطع الاتصال. يُرجى التأكد من الإنترنت والمحاولة مرة أخرى.")); }
  const data = await res.json().catch(() => null); if (res.ok && data) return data; if (res.ok) throw new Told(FAILED(), 502);      // an answer that is not the store's, such as a page of the network in between
  if (res.status === 401) { if (S.token === sentWith) setUser(null); throw new Told(t("Your session expired. Please sign in again.", "انتهت الجلسة. يُرجى تسجيل الدخول مرة أخرى."), 401); }
  throw new Told(data && data.error ? says(data.error) : FAILED(), res.status);
}

/* -------------------------------------------------------- signing in with Pi */
const listeners = [];
export const onUser = (f) => { listeners.push(f); };
export function setUser(user, token = null) { S.user = user; S.token = token; tab.set("session", user && { user, token }); listeners.forEach((f) => { try { f(user); } catch (e) { console.error(e); } }); }
export function restoreUser() { const s = tab.get("session"); if (s && s.user && s.token) setUser(s.user, s.token); }

async function whoIs(token) {
  const res = await fetch("https://api.minepi.com/v2/me", { headers: { Authorization: "Bearer " + token } }); if (!res.ok) throw new Error("Pi /v2/me: " + res.status);
  const { uid, username } = await res.json(); return { uid, username };
}
/** Pi's script, loaded once, and Pi.init once, before any other Pi call. */
let ready = null;
export function piSdk() {
  return (ready = ready || (async () => {
    if (!window.Pi) await new Promise((ok, no) => { const s = document.createElement("script"); s.src = "https://sdk.minepi.com/pi-sdk.js"; s.onload = ok; s.onerror = () => no(new Error("Pi's script did not load")); document.head.append(s); });
    await window.Pi.init({ version: "2.0", sandbox: S.config.piSandbox }); return window.Pi;
  })().catch((e) => { ready = null; throw e; }));
}
/** Inside Pi Browser. found: called with a payment that was never finished. */
export async function signInInside(scopes, found = () => {}) {
  const Pi = await piSdk(), late = new Promise((_, no) => setTimeout(() => no(new Told(t("Pi sign-in failed. Please try again.", "فشل تسجيل الدخول عبر Pi. يُرجى المحاولة مرة أخرى."))), 90000));
  const auth = await Promise.race([Pi.authenticate(scopes, found), late]); setUser(await whoIs(auth.accessToken), auth.accessToken); return S.user;
}

/*
  An ordinary browser: Pi's own sign-in page, and back. The start is kept in localStorage, not sessionStorage: on a phone Pi may bring the person back in a new tab.
  Only this browser has the value, it works once, and it ends after 15 minutes.
*/
const WAIT_MS = 15 * 60 * 1000;
const pending = () => { const p = device.get("oauth"); return p && p.state && Date.now() < p.exp ? p : null; };
export const redirectUri = () => location.origin + location.pathname;
export function signInOutside(after = null) {
  if (!S.config.piClientId) throw new Told(t("Pi sign-in is not set up for this address yet.", "تسجيل الدخول عبر Pi غير مُجهّز لهذا العنوان بعد."));
  const state = [...crypto.getRandomValues(new Uint8Array(18))].map((x) => x.toString(16).padStart(2, "0")).join(""); device.set("oauth", { state, after, back: location.search, exp: Date.now() + WAIT_MS });
  location.assign("https://accounts.pinet.com/oauth/authorize?" + new URLSearchParams({ response_type: "token", client_id: S.config.piClientId, redirect_uri: redirectUri(), scope: "username wallet_address", state }));
}
/** The answer of Pi's page, in the part of the address after #. -> null when there is none, { after } when signed in, { problem } otherwise */
export async function answerOfPi() {
  const q = new URLSearchParams(location.hash.slice(1)); if (!q.has("access_token") && !q.has("error")) return null;
  const p = pending(); device.set("oauth", null); history.replaceState(history.state, "", location.pathname + ((p && p.back) || location.search));
  const again = t("Sign-in was not completed in this browser. Please open the store in Pi Browser and sign in there.", "لم يكتمل تسجيل الدخول من هذا المتصفح. يُرجى فتح المتجر من متصفح Pi وتسجيل الدخول من هناك.");
  if (!p || q.get("state") !== p.state) return { problem: again }; const error = q.get("error"); if (error) return { problem: ["expired", "server_error"].includes(error) ? again : t("Sign-in was cancelled.", "تم إلغاء تسجيل الدخول.") };
  try { const token = q.get("access_token"); setUser(await whoIs(token), token); return { after: p.after }; } catch (e) { console.error("Pi sign-in:", e); return { problem: again }; }
}

/* --------------------------------------------------------------- the window */
/** One window for everything. locked(): true while it must not be closed. */
let win = null, last = null;
export function showWindow(title, html, { locked = () => false, closed = () => {}, wide = false } = {}) {
  if (!win) {
    win = document.createElement("div"); win.className = "pic pic-back"; win.id = "pic-window"; win.hidden = true; document.body.append(win); last = null;
    win.addEventListener("click", (e) => { if (e.target.closest("[data-pic-close]")) closeWindow(); }); document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !win.hidden) closeWindow(); });
  }
  if (win.hidden) last = document.activeElement; win.dir = S.lang === "ar" ? "rtl" : "ltr"; win.lang = S.lang; win.locked = locked; win.closed = closed;
  win.innerHTML = `<div class="pic-box${wide ? " wide" : ""}" role="dialog" aria-modal="true" aria-labelledby="pic-title" tabindex="-1"><div class="pic-head"><h2 id="pic-title">${esc(title)}</h2><button type="button" class="pic-x" data-pic-close aria-label="${t("Close", "إغلاق")}">&times;</button></div><div id="pic-body">${html}</div></div>`;
  win.hidden = false; document.documentElement.classList.add("pic-still"); win.firstChild.focus({ preventScroll: true }); win.scrollTop = 0;
}
export function closeWindow(force = false) { if (!win || win.hidden || (!force && win.locked())) return false; win.hidden = true; win.innerHTML = ""; document.documentElement.classList.remove("pic-still"); if (last && last.focus) last.focus({ preventScroll: true }); win.closed(); return true; }
export const windowOpen = () => !!win && !win.hidden;
/** A short line at the bottom of the page. */
let toast = null;
export function say(text) {
  if (!toast) { toast = document.createElement("div"); toast.className = "pic pic-toast"; toast.setAttribute("role", "status"); document.body.append(toast); }
  toast.dir = S.lang === "ar" ? "rtl" : "ltr"; toast.textContent = text; toast.classList.add("on"); clearTimeout(toast.off); toast.off = setTimeout(() => toast.classList.remove("on"), 6000);
}

/** The invoice as a file. path: "invoice/link" for the customer, "owner/invoice" for the owner, "owner/store/preview" for the preview. */
export async function getInvoice(path, what) {
  let tz = ""; try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch { /* the server uses UTC */ }
  const { url, no } = await api(path, { body: { ...what, lang: S.lang, tz } }), a = document.createElement("a"); a.href = url; a.download = no + ".pdf"; document.body.append(a); a.click(); a.remove();
}
export const STATUS = { awaiting_payment: ["Waiting for payment", "بانتظار الدفع"], paid: ["Paid", "مدفوع"], processing: ["Being prepared", "قيد التجهيز"], shipped: ["Shipped", "تم الشحن"], delivered: ["Delivered", "تم التسليم"], cancelled: ["Cancelled", "ملغي"], refunded: ["Refunded", "تم استرداد المبلغ"] };
export const statusText = (o) => t(...STATUS[o.refunded ? "refunded" : o.status]);

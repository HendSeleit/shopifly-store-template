/*
  Prices in dollars, and under them what they are in Pi now. The page only shows the price of Pi and asks this store's own server for it.
  What is paid is worked out by the server at the moment pay is pressed. Any element with data-pic-usd="12.5" in the template follows the price too.
*/
import { money, t, usdText } from "./core.js";

const VALID = 10000, NEXT = 7500, REST = 120000;      // an older price is never shown; the next one is asked for before the last one ends; two minutes without a touch and the page stops asking
let rate = null, sent = null, asked = null, busy = false, looked = "";
/** Two clocks of this device, and the longer time counts: one stands still while a phone sleeps, the other can be set back. */
export const clocks = () => ({ run: performance.now(), day: Date.now() });
const since = (c) => { const n = clocks(); return Math.max(0, n.run - c.run, n.day - c.day); };
let touched = clocks(), paying = () => false;
export const keepAsking = (f) => { paying = f; };
const age = () => (rate ? rate.age + since(sent) : Infinity);
const live = () => (!document.hidden && age() < VALID ? rate : null);
const rests = () => { if (paying()) touched = clocks(); return since(touched) >= REST; };
export const cents = (n) => Math.round(n * 100) / 100;
/** The same line as toPi in server/rate.js. */
const toPi = (usd, r) => { const n = usd / r; return n >= 1 ? Math.round(n * 100) / 100 : Math.max(1e-5, Math.round(n * 1e5) / 1e5); };
const grouped = (n) => (n >= 1000 ? n.toLocaleString("en-US", { maximumFractionDigits: 2 }) + " Pi" : money(n));
const piNow = (usd) => (live() ? "≈ " + grouped(toPi(usd, rate.usd)) : rests() ? t("Touch the screen to update the price", "المس الشاشة لتحديث السعر") : t("The Pi price is being updated", "يتم تحديث سعر Pi"));

export const priceHtml = (usd) => `<span class="pic-price"><b>${usdText(usd)}</b><span class="pic-pi" dir="auto" data-pic-usd="${Number(usd)}">${piNow(usd)}</span></span>`;
const words = () => (live() ? t(`You pay in Pi only. The dollar price is for reference, and the amount in Pi follows the market price on ${rate.from}. It is updated every 10 seconds. The amount is fixed when your wallet opens to confirm the payment.`, `الدفع بعملة Pi فقط. السعر بالدولار للاسترشاد، والمبلغ بعملة Pi يتبع سعر السوق على ${rate.from}، ويتحدث كل 10 ثوانٍ. يثبت المبلغ عند فتح محفظتك لتأكيد الدفع.`)
  : t("Payment opens again as soon as the Pi price is updated.", "يعود الدفع فور تحديث سعر Pi."));
export const rateLine = () => `<p class="pic-hint" data-pic-rate>${words()}</p>`;

export function showPrices() {
  document.querySelectorAll("[data-pic-usd]").forEach((el) => { const now = piNow(Number(el.dataset.picUsd)); if (el.textContent !== now) el.textContent = now; });
  document.querySelectorAll("[data-pic-rate]").forEach((el) => { const now = words(); if (el.textContent !== now) el.textContent = now; });
}
/** at: clocks() of before the question, so the way back counts as age too. */
export function setRate(r, at) { rate = r && r.usd > 0 && r.age >= 0 ? r : null; sent = at; showPrices(); }
async function ask() {
  const now = !!live() + "" + rests(); if (now !== looked) { looked = now; showPrices(); }
  if (document.hidden || rests() || busy || !document.querySelector("[data-pic-usd], [data-pic-rate]") || (live() && age() < NEXT) || (asked && since(asked) < (live() ? 1500 : 3000))) return;
  busy = true; const at = (asked = clocks()), stop = new AbortController(), late = setTimeout(() => stop.abort(), 8000);
  try { const res = await fetch("/api/pi/rate", { cache: "no-store", signal: stop.signal }); if (res.ok) setRate((await res.json()).rate, at); } catch (e) { console.warn("Pi price:", e.message); } finally { clearTimeout(late); busy = false; }
}
export function startPrices() {
  setInterval(ask, 500); document.addEventListener("visibilitychange", () => { if (!document.hidden) { asked = null; touched = clocks(); } ask(); });
  const wake = () => { const slept = rests(); touched = clocks(); if (slept) { asked = null; ask(); } }; for (const n of ["pointerdown", "touchmove", "wheel", "keydown", "input", "scroll"]) document.addEventListener(n, wake, { passive: true });
}

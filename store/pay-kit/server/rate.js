/*
  What 1 Pi is worth in dollars now, and what a price in dollars is in Pi. This one file is all there is to replace for another source.
  Every price of the store is written in dollars and paid in Pi . The sources, in this order:
    OKX (openapi.okx.com, the address its documentation names since 2026-05-20, then www.okx.com), then Kraken. No key is needed, and nothing about the store or a customer is sent.
  Asked by the server only, by one place for the whole store (piRate in checkout-db.js), when somebody needs it and at most once in 6 seconds:
    - no price is shown or paid with that is more than 10 seconds old. Its age is counted from the moment the source was asked, by the server, and is sent with it.
      After that there is none, and nothing can be paid until there is one again
    - when the first source fails, or is slow, the other one is asked at once and takes its place, and then stays the first one for ten minutes
    - within 15% of the last sure price: taken. Anything else, and a first price, is taken at once when both sources say about the same,
      or when one of them repeats it for some minutes while the other one is silent. While both answer and say different numbers, neither is believed,
      however long it lasts. Until then nothing can be paid
    - a number outside LOWEST and HIGHEST is a mistake of the source and counts as no answer
*/
const PLACES = {
  OKX: [["https://openapi.okx.com/api/v5/market/ticker?instId=PI-USDT", "https://www.okx.com/api/v5/market/ticker?instId=PI-USDT"], (d) => d.data[0].last],
  Kraken: [["https://api.kraken.com/0/public/Ticker?pair=PIUSD"], (d) => Object.values(d.result)[0].c[0]],
};
/** FRESH: a younger one is not asked for again. It is well below VALID, so the next one is here before the last one ends. AGAIN: without a price that can still be used, how soon the sources are asked again. */
export const FRESH = 6_000, AGAIN = 3_000, VALID = 10_000, GOOD_FOR = 86_400_000;
/** What a page gets: the price with its age now. A page counts on from there, so its device's own clock does not matter. */
export const withAge = (r) => (r ? { ...r, age: Math.max(0, Date.now() - r.at) } : null);
const JUMP = 0.15, AGREE = 0.05;
/** One source alone: seen this many times, over this long, and never this long apart. */
const TIMES = 4, STEADY = 180_000, GAP = 300_000;
/** Dollars for 1 Pi. Pi was between about $0.05 and $3 since it is traded. To be written higher here if it ever comes near. */
const LOWEST = 0.001, HIGHEST = 100;
/** Once Kraken has taken over it stays the first one this long, so the shown number does not go back and forth between the two. */
const STAY = 600_000;
/** How long a source has to answer, with its second address, and after how long without an answer the other source is asked as well. */
const ANSWER = 2500, SLOW = 700;

/** -> dollars, or 0 when this source gives no answer */
async function ask(from) {
  const [addresses, read] = PLACES[from], signal = AbortSignal.timeout(ANSWER);
  for (const url of addresses) {
    try {
      const r = await fetch(url, { headers: { Accept: "application/json", "User-Agent": "store/1.0" }, redirect: "manual", signal }); if (!r.ok) throw new Error("status " + r.status);
      const usd = Number(read(await r.json())); if (usd >= LOWEST && usd <= HIGHEST) return usd; throw new Error("no price");
    } catch (e) { console.error("Pi price:", from, e.message); }
  }
  return 0;
}
const near = (a, b, by) => Math.abs(a / b - 1) <= by;

/**
 * The next price. now: the last one used, or null. good: the last sure one. trying: a price that waits to be believed. since: when Kraken took over.
 * trying.times 0: both answered and say different numbers, since "differs", see stopOf.
 * -> { rate: { usd, from, at }, since } | { trying }: not sure yet, and nothing can be paid | {}: nothing new, the last one goes on
 */
export async function nextRate(now, good, trying, since = 0) {
  const stays = now && now.from === "Kraken" && Date.now() - since < STAY, [one, two] = stays ? ["Kraken", "OKX"] : ["OKX", "Kraken"];
  const at = Date.now(), is = (usd, from) => ({ rate: { usd, from, at }, since: stays && from === "Kraken" ? since : at });      // at: before the question, so a price is never younger on paper than it is
  const sure = (usd) => usd > 0 && good && at - good.at < GOOD_FOR && near(usd, good.usd, JUMP);
  const first = ask(one), soon = await Promise.race([first, new Promise((r) => setTimeout(r, SLOW))]); if (sure(soon)) return is(soon, one);
  const second = ask(two), only = (p, from) => p.then((usd) => { if (!sure(usd)) throw new Error("not sure"); return is(usd, from); });
  try { return await Promise.any([only(first, one), only(second, two)]); } catch { /* none of them alone is sure */ }
  const [a, b] = await Promise.all([first, second]), usd = a || b, from = a ? one : two; if (!usd) return {}; if (a && b && near(b, a, AGREE)) return is(a, one);
  if (a && b) { if (!trying || trying.times) console.error("PI_PRICE_DIFFERS " + JSON.stringify({ last: good && good.usd, [one]: a, [two]: b })); return { trying: { usd: a, from: one, since: at, at, times: 0, differs: (trying && trying.differs) || at, said: { [one]: a, [two]: b } } }; }      // the other one says no: the minutes of one source alone start again
  const again = trying && at - trying.at <= GAP && near(usd, trying.usd, AGREE); if (again && trying.from !== from) return is(usd, from);      // the two said the same, a moment apart
  const seen = again ? { ...trying, at, times: trying.times + 1 } : { usd, from, since: at, at, times: 1 }; if (seen.times >= TIMES && at - seen.since >= STEADY) return is(usd, from);
  if (!again) console.error("PI_PRICE_JUMP " + JSON.stringify({ last: good && good.usd, [one]: a, [two]: b })); return { trying: seen };
}

/** Nothing can be paid because the two sources differ: { at: since when, OKX, Kraken }, or null. An older answer than five minutes says nothing about now. */
export const stopOf = (trying) => (trying && trying.times === 0 && trying.said && Date.now() - trying.at <= GAP ? { at: trying.differs, OKX: trying.said.OKX, Kraken: trying.said.Kraken } : null);

/** Dollars -> Pi. From 1 Pi up two decimals, below it five, and never less than 0.00001: a cent is never free. The page has the same line in js/price.js. */
export function toPi(usd, rate) { const n = usd / rate; return n >= 1 ? Math.round(n * 100) / 100 : Math.max(1e-5, Math.round(n * 1e5) / 1e5); }
const r7 = (n) => Math.round(n * 1e7) / 1e7;
export const cents = (n) => Math.round(n * 100) / 100;

/** An order's amounts in Pi at one price of Pi. The dollars are added up first and become Pi once, so the total is what the page showed. The lines are parts of that total, to its last decimal. */
export function piOf(order, rate) {
  const lines = order.items.map((i) => cents(i.usd * i.qty)), all = order.shipping ? [...lines, order.shipping.usd] : lines, total = toPi(order.usd, rate.usd);
  let parts = all.map((x) => r7(x / rate.usd)); const rest = () => r7(total - parts.slice(0, -1).reduce((n, x) => n + x, 0));
  if (all.at(-1) > 0 ? rest() <= 0 : rest() !== 0) { let sum = 0, done = 0; parts = all.map((x) => { sum += x; const to = r7((total * sum) / order.usd), part = r7(to - done); done = to; return part; }); } else parts[parts.length - 1] = rest();      // the rounding goes to the last line, the delivery when there is one
  const items = order.items.map((i, k) => ({ ...i, unitPrice: r7(parts[k] / i.qty), lineTotal: parts[k] }));
  return { items, subtotal: r7(parts.slice(0, items.length).reduce((n, x) => n + x, 0)), shipping: order.shipping ? { ...order.shipping, price: parts.at(-1) } : null, total, rate };
}

/** "$1,250" and "$0.01": the same words in every language. */
export const usdText = (n) => "$" + Number(n).toLocaleString("en-US", { minimumFractionDigits: Number.isInteger(Number(n)) ? 0 : 2, maximumFractionDigits: 2 });
/** A price that a person typed: up to 999,999,999.99. -> number or null */
export const usdTyped = (v) => (/^\d{1,9}(\.\d{1,2})?$/.test(String(v ?? "")) && Number(v) > 0 ? Number(v) : null);

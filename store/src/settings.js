// إعدادات حزمة الدفع في متجر التاجر. السعر والكمية من المنصة في كل مرة، فلا يُدفع طلب أُلغي أو دُفع من قبل، ولا يُصدَّق سعر من المتصفح.
import { env as own } from "cloudflare:workers";
import { ask, parts } from "./link.js";
const net = parts(own.STORE_LICENSE_KEY)?.net; if (net) process.env.NETWORK = net; // قاعدة الطلبات تقرأ الشبكة أيضًا
const ITEM = /^([a-f0-9]{24})-(\d{1,2})$/, tickets = (ids) => [...new Set(ids.map((id) => ITEM.exec(id)?.[1]).filter(Boolean))];
const GONE = "One of the products is no longer available. Please refresh the page.";
// الطلب يُدفع كاملًا: كل سطور التذكرة بكمياتها كلها، فلا يصير طلب مدفوعًا بسطر واحد منه
// سعر التوصيل حُسب لدولة، فالعنوان يجب أن يكون فيها
const AWAY = "The delivery price is for another country. Please choose that country in the address, or order again from the cart.", away = (full, who) => !!who?.countryCode && full.some((x) => x.to && x.to !== who.countryCode);
const whole = (full, items) => { const n = new Map(items.map((i) => [i.id, i.qty])); return n.size === items.length && full.length === items.length && full.every((x) => n.get(x.id) === x.stock); };
// ما دُفع بعملة Pi في هذه التذكرة: مجموع سطورها كما وزعها طلب الحزمة
const piOf = (order, ticket) => { const own = order.items.filter((i) => i.id.startsWith(ticket + "-")), sum = own.reduce((n, i) => n + (Number(i.lineTotal) || 0), 0); return Math.round((own.length === order.items.length ? Number(order.total) || sum : sum) * 1e7) / 1e7; };
const linesOf = (order, ticket) => order.items.filter((i) => i.id.startsWith(ticket + "-")).map((i) => [Number(i.id.slice(ticket.length + 1)), i.qty]);
const fullOf = async (env, t) => { const r = await ask(env, "bill", { tickets: t }); if (r.status !== 200) throw new Error("bill " + r.status); return (await r.json()).items; };
const box = (env, path, body) => env.STORE_DATA.get(env.STORE_DATA.idFromName("store")).fetch("https://store/" + path, { method: "POST", body: JSON.stringify(body) }).then((r) => r.json());
const where = (c) => { if (!c?.fullName) return undefined; const place = [c.country, c.region, c.city, c.address1, c.building, c.address2, c.postal].filter(Boolean).join("، "); return { name: String(c.fullName).slice(0, 80), phone: [c.phone, c.phone2].filter(Boolean).join(" / ").slice(0, 60), place: place.slice(0, 400), ...(c.notes ? { note: String(c.notes).slice(0, 300) } : {}) }; };
// كم رُدّ من مبلغ هذه الدفعة حتى الآن، من 0 إلى 1. أمواله الزائدة من دفعة ثانية لا تُحسب
const shareOf = (o) => { const all = Number(o.total), back = (o.refunds || []).filter((r) => r.payment === o.txid).reduce((n, r) => n + Number(r.amount), 0); return all > 0 && back > 0 ? Math.min(1, back / all) : 0; };
export const SETTINGS = {
  storeName: "Store", orderPrefix: "ORD", invoicePrefix: "INV", askEmail: false,
  async products(env, ids) { const t = tickets(ids).slice(0, 20); if (!t.length) return []; return (await fullOf(env, t)).filter((x) => ids.includes(x.id)); },
  async check(env, items, who) { const t = tickets(items.map((i) => i.id)), full = t.length && t.length <= 20 ? await fullOf(env, t) : []; return !full.length || !whole(full, items) ? GONE : away(full, who) ? AWAY : ""; },
  shipping: [{ id: "site", nameEn: "Delivery by the store", nameAr: "توصيل من المتجر", days: "2-5", usd: 0, freeOver: null }],
  // صاحب الهدية: رقمه عند Pi محفوظ هنا منذ دخوله المتجر، ولا يُكتب في أي صفحة
  async person(env, id) { return /^[a-f0-9]{64}$/.test(id) ? (await box(env, "who", { id })).person : null; },
  async onChange(env, what, order) {
    if (what === "gift") return void (await box(env, "event", { event: { what, id: order.id, to: order.person, amount: order.amount, message: order.message } }));
    for (const ticket of tickets(order.items.map((i) => i.id))) await box(env, "event", { event: { what, ticket, order: order.id, ref: order.txid || order.id, status: order.status, ...(what === "paid" ? { lines: linesOf(order, ticket), pi: piOf(order, ticket) } : {}), all: !!order.refunded, ...(what === "refunded" && !order.refunded ? { share: shareOf(order) } : {}) }, ...(what === "paid" ? { ship: where(order.customer) } : {}) });
  }
};

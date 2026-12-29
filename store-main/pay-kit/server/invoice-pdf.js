import { PDFDocument, rgb } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import bidiFactory from "bidi-js";
import { ARABIC, BOLD, LATIN } from "./fonts.js";

/*
  The invoice as a PDF with real letters in it, the same on every device. Drawn in Arabic or English. Arabic letters are joined by the font, and mixed lines (an English name in an Arabic line)
  are put in order by the Unicode rules (bidi-js). It is not a tax invoice, and says so.
*/
const bidi = bidiFactory(), bytes = (b64) => Uint8Array.from(Buffer.from(b64, "base64")), W = 595, H = 842, M = 44, INK = rgb(0.11, 0.11, 0.13), SOFT = rgb(0.38, 0.38, 0.43), LINE = rgb(0.84, 0.84, 0.87), PANEL = rgb(0.965, 0.965, 0.975);
const pi = (n) => Number(n).toFixed(7).replace(/\.?0+$/, "") + " Pi", usd = (n) => "$" + Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }), sum = (list) => list.reduce((n, x) => n + Math.round(x.amount * 1e7), 0) / 1e7;
const MARKS = /[\u2066-\u2069]/, ltr = (s) => `\u2066${s}\u2069`, own = (s) => `\u2068${s}\u2069`;      // a number, a date or a name keeps its own direction inside the line
const ARAB = /[\u0600-\u06ff\u0750-\u077f\ufb50-\ufdff\ufe70-\ufeff]/;

const tidy = (s) => String(s ?? "").normalize("NFC").replace(/[\u064b-\u0652\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, "").replace(/\s+/g, " ").trim();
/** Whether this file has every letter of these texts. */
export function canWrite(list) { const has = new Set([ARABIC, LATIN].flatMap((f) => fontkit.create(bytes(f)).characterSet)); return list.every((s) => [...tidy(s)].every((c) => has.has(c.codePointAt(0)))); }

/** preview: a made-up order for the merchant to look at, and the file says so. o: the order. store: { name, address, phone, site, reg, logo }. -> the bytes of the file */
export async function invoicePdf({ o, store, lang, tz, network, preview = false }) {
  const ar = lang === "ar", t = (en, a) => (ar ? a : en), doc = await PDFDocument.create(); doc.registerFontkit(fontkit); const [regular, bold, latin] = await Promise.all([ARABIC, BOLD, LATIN].map((f) => doc.embedFont(bytes(f), { subset: true, features: { liga: false } }))), sets = new Map([regular, bold, latin].map((f) => [f, new Set(f.getCharacterSet())]));
  const has = (f, c) => sets.get(f).has(c.codePointAt(0)), known = (c) => has(regular, c) || has(latin, c);
  /** The text, or `or` when most of it is in letters this file does not have (Chinese, for example). */
  const text = (s, or = "") => { const list = [...tidy(s)], ok = list.filter(known); return ok.length >= list.length * 0.7 ? ok.join("") : or; };
  /** The pieces of one line from left to right, each with its own font. */
  function pieces(line, font) {
    const { levels } = bidi.getEmbeddingLevels(line, ar && ARAB.test(line) ? "rtl" : "ltr"), out = []; let i = 0;
    for (const c of line) { if (MARKS.test(c)) { i++; continue; } const level = levels[i], f = has(font, c) ? font : has(regular, c) ? regular : latin, last = out[out.length - 1]; const s = level % 2 ? bidi.getMirroredCharacter(c) || c : c; if (last && last.level === level && (last.font === f || c === " ")) last.s += s; else out.push({ level, font: f, s }); i += c.length; }
    for (let l = Math.max(0, ...out.map((x) => x.level)); l > 0; l--) for (let a = 0; a < out.length; a++) if (out[a].level >= l) { let b = a; while (b + 1 < out.length && out[b + 1].level >= l) b++; out.splice(a, b - a + 1, ...out.slice(a, b + 1).reverse()); a = b; }
    return out.map((x) => ({ font: x.font, s: x.level % 2 && !/\p{Script=Arabic}/u.test(x.s) ? [...x.s].reverse().join("") : x.s }));      // the font turns Arabic letters around by itself, and nothing else
  }
  const width = (line, size, font = regular) => pieces(line, font).reduce((n, p) => n + p.font.widthOfTextAtSize(p.s, size), 0);
  function wrap(s, size, most, font = regular) {
    const out = []; let line = ""; for (let word of s.split(" ").filter(Boolean)) { while (width(word, size, font) > most) { let n = word.length - 1; while (n > 1 && width(word.slice(0, n), size, font) > most) n--; if (line) out.push(line); line = ""; out.push(word.slice(0, n)); word = word.slice(n); } const next = line ? line + " " + word : word; if (width(next, size, font) > most) { out.push(line); line = word; } else line = next; }
    if (line) out.push(line); return out;
  }
  let page = null, y = 0; const add = () => { page = doc.addPage([W, H]); y = H - M; }, room = (h) => { if (y - h < M + 34) { add(); return true; } return false; }; add();
  /** from: the distance from the side where reading starts. side "end": from the other side. */
  function put(s, from, at, { size = 10, font = regular, color = INK, side = "start" } = {}) { const w = width(s, size, font); let x = (side === "start") !== ar ? M + from : W - M - from - w; for (const p of pieces(s, font)) { page.drawText(p.s, { x, y: at, size, font: p.font, color }); x += p.font.widthOfTextAtSize(p.s, size); } }
  const rule = () => page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.7, color: LINE }), full = W - 2 * M;
  const when = (at) => { const d = (zone) => new Intl.DateTimeFormat("en-GB", { timeZone: zone, day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(at)).replace(",", ""); try { return tz ? d(tz) : d("UTC") + " UTC"; } catch { return d("UTC") + " UTC"; } };

  /* who sells, and the number */
  let left = 0; if (store.logo) try { const img = await (store.logo.startsWith("data:image/png") ? doc.embedPng(store.logo) : doc.embedJpg(store.logo)), k = Math.min(110 / img.width, 56 / img.height), w = img.width * k, h = img.height * k; page.drawImage(img, { x: ar ? W - M - w : M, y: y - h, width: w, height: h }); left = h + 16; } catch (e) { console.error("Invoice logo:", e.message); }
  const top = y; put(preview ? t("Preview", "معاينة") : t("Invoice", "فاتورة"), 0, y - 20, { size: 24, font: bold, side: "end" }); let r = y - 42; for (const [k, v] of [[t("Invoice number", "رقم الفاتورة"), o.invoice.no], [t("Date", "التاريخ"), when(o.invoice.at)], [t("Order", "الطلب"), o.id]]) { put(`${k}: ${ltr(v)}`, 0, r, { size: 9.5, color: SOFT, side: "end" }); r -= 15; }
  y -= left + 14; for (const l of wrap(text(store.name, "-"), 14, 250, bold)) { put(l, 0, y, { size: 14, font: bold }); y -= 19; }
  for (const v of [store.address, store.site, store.phone, store.reg && `${t("Registration number", "رقم السجل")}: ${ltr(text(store.reg))}`]) for (const l of wrap(v ? (MARKS.test(v) ? v : text(v)) : "", 9.5, 250)) { put(l, 0, y, { size: 9.5, color: SOFT }); y -= 14; } y = Math.min(y, r, top - 70) - 6; rule(); y -= 22;
  /* who bought */
  const c = o.customer || {}; put(t("Customer", "العميل"), 0, y, { size: 11, font: bold }); y -= 16;
  for (const v of [text(c.fullName), o.username && `${t("Pi account", "حساب Pi")}: ${ltr("@" + text(o.username))}`, o.shipping && [c.building, c.address1, c.address2, c.city, c.region, c.country, c.postal].map((x) => text(x)).filter(Boolean).map(own).join(ar ? "، " : ", ")]) for (const l of wrap(v || "", 9.5, full)) { put(l, 0, y, { size: 9.5 }); y -= 14; } y -= 16;
  /* what was bought: the name, how many, dollars, Pi */
  const Q = 205, U = 120, head = () => { page.drawRectangle({ x: M, y: y - 7, width: full, height: 22, color: PANEL }); put(t("Item", "المنتج"), 8, y, { font: bold }); put(t("Quantity", "الكمية"), Q, y, { font: bold, side: "end" }); put(t("Price", "السعر"), U, y, { font: bold, side: "end" }); put(t("Paid", "المدفوع"), 8, y, { font: bold, side: "end" }); y -= 25; }; head();
  for (const i of [...o.items.map((x) => [text(x.name, x.id), String(x.qty), usd(x.usd), x.lineTotal]), ...(o.shipping ? [[t("Shipping", "الشحن") + ": " + text(t(o.shipping.nameEn, o.shipping.nameAr)), "", usd(o.shipping.usd), o.shipping.price]] : [])]) {
    const lines = wrap(i[0], 10, full - Q - 60); if (room(lines.length * 14 + 12)) head(); put(i[1], Q, y, { side: "end" }); put(i[2], U, y, { side: "end" }); put(pi(i[3]), 8, y, { side: "end" }); for (const l of lines) { put(l, 8, y); y -= 14; } y += 5; rule(); y -= 16;
  }
  const pair = (k, v, how = {}) => { const list = wrap(v, how.size || 10, 330, how.font); room(list.length * 15); put(k, 8, y, how); for (const l of list) { put(l, 8, y, { ...how, side: "end" }); y -= how.size ? 20 : 15; } };
  const extra = o.extraPayments || [], back = o.refunds || []; y -= 4; pair(t("Total paid", "إجمالي المدفوع"), `${pi(o.total)} (${usd(o.usd)})`, { size: 13, font: bold }); pair(t("Paid on", "تاريخ الدفع"), when(o.paidAt)); for (const x of extra) pair(t("Second payment, by mistake", "دفعة ثانية بالخطأ"), pi(x.amount));
  if (back.length) {
    y -= 12; room(60); put(t("Refunds", "المبالغ المستردة"), 8, y, { size: 11, font: bold }); y -= 18; for (const x of back) { pair(when(x.at), pi(x.amount)); for (const l of wrap(text(x.message), 9, full - 16)) { room(13); put(l, 8, y, { size: 9, color: SOFT }); y -= 13; } }
    const gone = sum(back), all = sum([{ amount: o.total }, ...extra]); y -= 3; pair(t("Total refunded", "إجمالي المسترد"), pi(gone), { size: 11, font: bold }); pair(t("Left after refunds", "الصافي بعد الاسترداد"), pi(Math.round((all - gone) * 1e7) / 1e7), { size: 11, font: bold });
  }
  /* what anybody can check: the whole numbers, each on a line of its own, so they can be read and copied. No wallet address is written here. */
  const code = (k, v) => { if (!v) return; room(30); put(k, 8, y, { size: 9, color: SOFT }); y -= 13; for (const l of wrap(text(v), 10, full - 16)) { put(l, 8, y, { size: 10 }); y -= 17; } }, title = (s) => { y -= 4; room(48); put(s, 8, y, { font: bold }); y -= 16; };
  const TX = t("Transaction number on Pi's blockchain (txid)", "رقم المعاملة على سلسلة Pi (txid)"), ID = t("Payment number at Pi (payment ID)", "رقم الدفعة لدى Pi (payment ID)"), chain = network === "mainnet" ? t("Pi's main network (Pi Network)", "شبكة Pi الرئيسية (Pi Network)") : t("Pi's test network (Pi Testnet)", "شبكة Pi التجريبية (Pi Testnet)");
  y -= 12; room(110); put(t("Proof of payment", "إثبات الدفع"), 8, y, { size: 11, font: bold }); y -= 18; pair(t("Network", "الشبكة"), chain); pair(t("The store confirmed the payment with Pi's server", "أكّد المتجر الدفع مع خادم Pi"), when(o.paidAt)); y -= 3; code(TX, o.txid); code(ID, o.paymentId);
  for (const x of extra) { title(`${t("Second payment, by mistake", "دفعة ثانية بالخطأ")}: ${ltr(pi(x.amount))}`); pair(t("Confirmed with Pi's server", "تأكدت مع خادم Pi"), when(x.at)); code(TX, x.txid); code(ID, x.paymentId); }
  for (const x of back) { title(`${t("Refund", "مبلغ مسترد")}: ${ltr(pi(x.amount))}`); pair(t("Arrived on Pi's network", "وصل على شبكة Pi"), when(x.at)); code(TX, x.txid); code(ID, x.paymentId); }
  y -= 8; const notes = [preview && t("A preview for the merchant to approve, with made-up numbers. It is not an issued invoice.", "معاينة ليعتمدها التاجر، بأرقام غير حقيقية. ليست فاتورة صادرة."), t("This is not a tax invoice.", "هذه ليست فاتورة ضريبية."), t("The payment was made in Pi. The dollar price is for reference, at the price of Pi at that moment.", "تم الدفع بعملة Pi. السعر بالدولار للاسترشاد، بسعر Pi وقت الدفع."), o.status === "cancelled" && t("The order was cancelled.", "تم إلغاء الطلب."), network !== "mainnet" && t("Paid on Pi's test network: a trial, not a real sale.", "تم الدفع على شبكة Pi التجريبية: عملية تجريبية وليست بيعًا حقيقيًا.")].filter(Boolean);
  room(notes.length * 15 + 10); notes.forEach((n, i) => { for (const l of wrap(tidy(n), i ? 9 : 10.5, full, i ? regular : bold)) { room(15); put(l, 0, y, { size: i ? 9 : 10.5, font: i ? regular : bold, color: i ? SOFT : INK }); y -= 15; } });
  const pages = doc.getPages(); pages.forEach((p, i) => { page = p; put(`${o.invoice.no} · ${i + 1}/${pages.length}`, 0, M - 14, { size: 8, color: SOFT, side: "end" }); });
  doc.setTitle(`${o.invoice.no} ${text(store.name)}`); doc.setProducer("pi-checkout"); doc.setCreator("pi-checkout"); return doc.save();
}

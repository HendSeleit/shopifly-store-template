/*
  The owner's part: <div id="pi-owner"></div> on a page of the template's own panel. Orders, their status, tracking, and refunds. The server lets one Pi account in: ADMIN_PI_USERNAME.
  Customers' wallet addresses are never shown here: the server does not send them.
*/
import { $, S, STATUS, Told, addressHtml, answerOfPi, api, closeWindow, esc, getInvoice, inPiBrowser, money, onUser, restoreUser, say, says, setUser, showWindow, signInInside, signInOutside, statusText, t, usdText, when, why } from "./core.js";

let root = null, list = [], state = { status: "", q: "", more: false, refunds: false, counts: {} }, note = "";
const btn = (act, text, kind = "", id = "") => `<button type="button" class="pic-btn ${kind}" data-own="${act}" data-id="${esc(id)}">${text}</button>`;
const line = (k, v) => (v ? `<div class="pic-line"><span>${k}</span><span>${v}</span></div>` : ""), bdi = (v) => `<bdi>${esc(v)}</bdi>`;
const WAYS = { paid: ["processing", "shipped", "delivered", "cancelled"], processing: ["shipped", "delivered", "cancelled"], shipped: ["delivered", "processing", "cancelled"], delivered: ["shipped"] };
/** The same steps as setStatus in server/checkout-db.js: something that is sent goes through "shipped". */
const steps = (o) => (o.refunded ? [] : (WAYS[o.status] || []).filter((x) => !(x === "delivered" && o.shipping && o.status !== "shipped")));

async function read(more = false) {
  if (!S.token) return draw(); try { const r = await api("owner/orders", { query: { status: state.status, q: state.q, ...(more && list.length ? { before: list[list.length - 1].createdAt } : {}) } }); list = more ? [...list, ...r.orders] : r.orders; Object.assign(state, { more: r.more, counts: r.counts, refunds: r.refunds, invoices: r.invoices }); note = ""; } catch (e) { note = why(e); if (e.status === 403) { list = []; } } draw();
}
function draw() {
  root.dir = S.lang === "ar" ? "rtl" : "ltr"; root.lang = S.lang; root.classList.add("pic", "pic-owner");
  if (!S.token) { root.innerHTML = `${note ? `<p class="pic-msg bad">${esc(note)}</p>` : ""}<p>${t("Sign in with the store owner's Pi account.", "يُرجى تسجيل الدخول بحساب Pi الخاص بمالك المتجر.")}</p>${btn("in", t("Sign in with Pi", "تسجيل الدخول عبر Pi"))}`; return; }
  const tabs = [["", t("All", "الكل")], ...["awaiting_payment", "paid", "processing", "shipped", "delivered", "cancelled", "refunded"].map((x) => [x, t(...STATUS[x])]), ["back", t("Needs a look: money to give back or not confirmed", "تحتاج مراجعة: مبلغ يُرد أو لم يتأكد")]];
  root.innerHTML = `<div class="pic-acts start">${bdi("@" + S.user.username)}<span class="pic-acts">${btn("store", t("Store details", "بيانات المتجر"), "ghost")}${btn("out", t("Sign out", "تسجيل الخروج"), "ghost")}</span></div>${note ? `<p class="pic-msg bad">${esc(note)}</p>` : ""}${notice()}
    <form class="pic-find"><select name="status" aria-label="${t("Status", "الحالة")}">${tabs.map(([k, v]) => `<option value="${k}" ${k === state.status ? "selected" : ""}>${v}${k && state.counts[k] ? ` (${state.counts[k]})` : ""}</option>`).join("")}</select><input name="q" value="${esc(state.q)}" placeholder="${t("Order, invoice or Pi name", "رقم الطلب أو الفاتورة أو اسم المستخدم")}" aria-label="${t("Search", "بحث")}" maxlength="60"><button class="pic-btn">${t("Search", "بحث")}</button></form>
    ${list.map(card).join("") || `<p>${t("No orders here.", "لا توجد طلبات هنا.")}</p>`}${state.more ? btn("more", t("Show more", "عرض المزيد"), "ghost") : ""}`;
}
const map = (l) => `<bdi>${l.lat}, ${l.lng}</bdi>${l.accuracy == null ? "" : ` <small>(${t(`accurate to about ${l.accuracy} m`, `بدقة نحو ${l.accuracy} متر`)})</small>`}`;
function card(o) {
  const c = o.customer || {}, last = (o.history || []).slice(-1)[0] || {}, wait = o.transfers.find((x) => x.status === "waiting");
  return `<details class="pic-order"><summary><bdi>${esc(o.id)}</bdi><span class="pic-tag ${o.refunded ? "refunded" : o.status}">${statusText(o)}</span><small>${bdi("@" + (o.username || "-"))} · ${when(o.createdAt)}</small></summary>
    ${o.refundNeeded && !o.refunded ? `<p class="pic-msg bad">${t("Money has to go back to the customer.", "يوجد مبلغ يجب رده إلى العميل.")}</p>` : ""}${o.moneySent ? `<p class="pic-msg">${t("The customer sent the money, and Pi has not confirmed it yet. The store asks Pi by itself.", "أرسل العميل المبلغ، ولم تؤكده Pi بعد. يسأل المتجر Pi تلقائيًا.")}</p>${o.moneySent.close ? btn("close", t("Close the order without payment", "إغلاق الطلب بلا دفع"), "ghost", o.id) : ""}` : ""}
    ${o.items.map((i) => `<div class="pic-item">${i.img ? `<img src="${esc(i.img)}" alt="">` : ""}<span>${esc(i.name)} × ${i.qty}</span><b>${usdText(i.usd * i.qty)}</b></div>`).join("")}
    ${line(t("Shipping", "الشحن"), o.shipping && `${esc(S.lang === "ar" ? o.shipping.nameAr : o.shipping.nameEn)} ${usdText(o.shipping.usd)}`)}${line(t("Total", "الإجمالي"), `<b>${o.txid ? money(o.total) + " · " : ""}${usdText(o.usd)}</b>`)}${line(t("Transaction", "رقم المعاملة"), o.txid && `<span class="pic-code">${bdi(o.txid)}</span>`)}
    ${line(t("Invoice", "الفاتورة"), o.invoice && `${bdi(o.invoice.no)} ${btn("invoice", t("Download PDF", "تنزيل PDF"), "ghost", o.id)}`)}${line(t("Invoice", "الفاتورة"), o.invoiceWaits && t("Waits for your approval of the invoice", "تنتظر اعتمادك شكل الفاتورة"))}${line(t("Name", "الاسم"), esc(c.fullName))}${line(t("Mobile", "الهاتف المحمول"), [c.phone, c.phone2].filter(Boolean).map(bdi).join("<br>"))}${line(t("Email", "البريد الإلكتروني"), c.email && bdi(c.email))}${line(t("Address", "العنوان"), o.shipping && addressHtml(c))}${line(t("Position on the map", "الموقع على الخريطة"), o.location && map(o.location))}${line(t("Customer's notes", "ملاحظات العميل"), esc(c.notes))}
    ${line(t("Tracking number", "رقم التتبع"), o.tracking && esc(o.tracking.carrier) + " " + bdi(o.tracking.number))}${line(t("Last note", "آخر ملاحظة"), last.by === "store" && esc(last.note))}
    ${steps(o).length ? `<form class="pic-status" data-id="${esc(o.id)}"><div class="pic-row"><div class="pic-field"><label>${t("New status", "الحالة الجديدة")}</label><select name="status">${steps(o).map((x) => `<option value="${x}">${t(...STATUS[x])}</option>`).join("")}</select></div><div class="pic-field"><label>${t("Note to the customer (optional)", "ملاحظة للعميل (اختياري)")}</label><input name="note" maxlength="300"></div></div>
      ${o.shipping ? `<div class="pic-row"><div class="pic-field"><label>${t("Shipping company", "شركة الشحن")}</label><input name="carrier" maxlength="60"></div><div class="pic-field"><label>${t("Tracking number", "رقم التتبع")}</label><input name="tracking" dir="ltr" maxlength="60"></div></div>` : ""}<button class="pic-btn">${t("Save the status", "حفظ الحالة")}</button></form>` : ""}
    ${o.payments.map((p) => `<div class="pic-line"><span>${p.second ? t("Second payment", "دفعة ثانية") : t("Payment", "الدفعة")}: ${money(p.paid)}<br><small>${t("Left to refund", "المتبقي القابل للرد")}: ${money(p.left)}</small></span>${p.left > 0 && !wait ? (p.open ? (state.refunds ? `<button type="button" class="pic-btn ghost" data-own="refund" data-id="${esc(o.id)}" data-pay="${esc(p.payment)}">${t("Refund", "رد المبلغ")}</button>` : `<small>${t("Refunds are closed", "الاسترداد مغلق")}</small>`) : `<small>${t("Opens after delivery or cancellation", "يُتاح بعد التسليم أو الإلغاء")}</small>`) : ""}</div>`).join("")}
    ${o.transfers.map((x) => `<div class="pic-line"><span>${t("Refund", "استرداد")} ${money(x.amount)}${x.message ? `<br><small>${esc(x.message)}</small>` : ""}</span><span>${x.status === "arrived" ? "✓ " + t("Arrived", "وصل") : x.status === "cancelled" ? t("Cancelled", "ملغي") : x.sent ? t("Sent, Pi is recording it", "أُرسل، وما زالت Pi تسجّله") : `<a class="pic-btn" href="${esc(signPage())}?id=${encodeURIComponent(x.id)}&lang=${esc(S.lang)}">${t("Sign and send", "توقيع وإرسال")}</a> ${btn("drop", t("Cancel", "إلغاء"), "ghost", x.id)}`}</span></div>`).join("")}
    ${(o.refunds || []).length && !o.restocked && (["delivered", "cancelled"].includes(o.status) || o.refunded) ? btn("restock", t("The pieces came back: sell them again", "عادت القطع: إتاحتها للبيع مرة أخرى"), "ghost", o.id) : ""}</details>`;
}
/** A logo of any size becomes small here, on the merchant's own device. */
async function small(file) {
  const url = URL.createObjectURL(file), img = new Image(); try { img.src = url; await img.decode(); } catch { throw new Told(t("This picture could not be read.", "تعذرت قراءة هذه الصورة.")); } finally { URL.revokeObjectURL(url); }
  for (const most of [480, 320, 200]) { const k = Math.min(1, most / Math.max(img.width, img.height)), c = document.createElement("canvas"); c.width = Math.max(1, Math.round(img.width * k)); c.height = Math.max(1, Math.round(img.height * k)); const g = c.getContext("2d"); g.drawImage(img, 0, 0, c.width, c.height); const png = c.toDataURL("image/png"); if (png.length < 250000) return png; } throw new Told(t("This picture is too large.", "هذه الصورة كبيرة جدًا."));
}
/** Filled in by the merchant, by hand. Saving opens the preview; only the approval there puts it on invoices. */
async function askStore(d) {
  if (!d) try { d = (await api("owner/store")).store; } catch (e) { return say(why(e)); } let logo = d.logo || ""; const field = (k, label, more = "", must = true) => `<div class="pic-field"><label for="pic-s-${k}">${label}${must ? ' <span class="req">*</span>' : ""}</label><input id="pic-s-${k}" name="${k}" value="${esc(d[k])}" ${more} ${must ? "required" : ""}></div>`;
  showWindow(t("Store details", "بيانات المتجر"), `<form id="pic-store"><p class="pic-hint">${t("Fill in your store's details, then look at the invoice and approve it. The name appears in the customer's wallet too.", "يُرجى كتابة بيانات متجرك، ثم مراجعة شكل الفاتورة واعتمادها. ويظهر الاسم في محفظة العميل أيضًا.")}</p>${field("name", t("Store name", "اسم المتجر"), 'maxlength="60"')}${field("site", t("The store's address on Pi, or its own domain", "عنوان المتجر على Pi أو نطاقه الخاص"), 'maxlength="120" dir="ltr" placeholder="name.pinet.com" autocapitalize="none"')}${field("address", t("Postal address (the city and the country at least)", "العنوان (المدينة والدولة على الأقل)"), 'maxlength="200"')}${field("phone", t("Phone (optional)", "الهاتف (اختياري)"), 'maxlength="40" dir="ltr"', false)}${field("reg", t("Registration number (optional)", "رقم السجل (اختياري)"), 'maxlength="60" dir="ltr"', false)}
    <div class="pic-field"><label for="pic-s-file">${t("Logo (optional)", "الشعار (اختياري)")}</label><img id="pic-logo" class="pic-logo" alt="" hidden><input id="pic-s-file" name="file" type="file" accept="image/png,image/jpeg,image/webp"><button type="button" class="pic-link" id="pic-nologo" hidden>${t("Remove the logo", "إزالة الشعار")}</button></div><p id="pic-error" class="pic-msg bad" hidden></p><button class="pic-btn">${t("Save and preview", "حفظ ومعاينة")}</button></form>`);
  const f = $("store"), show = () => { $("logo").hidden = $("nologo").hidden = !logo; if (logo) $("logo").src = logo; }; show();
  f.elements.file.addEventListener("change", async () => { if (f.elements.file.files[0]) try { logo = await small(f.elements.file.files[0]); show(); } catch (e) { bad(e); } }); $("nologo").addEventListener("click", () => { logo = ""; f.elements.file.value = ""; show(); });
  f.addEventListener("submit", async (e) => { e.preventDefault(); const b = f.querySelector(".pic-btn"), g = f.elements; b.disabled = true; try { const r = await api("owner/store", { body: { name: g.name.value, address: g.address.value, phone: g.phone.value, site: g.site.value, reg: g.reg.value, logo } }); await read(); preview(r); } catch (x) { bad(x); b.disabled = false; } });
}
const bad = (e) => { const m = $("error"); if (m) { m.textContent = why(e); m.hidden = false; } };
/** The top of the invoice as it will be, and the whole of it as a file. */
function preview({ store: d, approved, waiting }) {
  showWindow(t("Look at your invoice", "معاينة الفاتورة"), `<div class="pic-paper">${d.logo ? `<img class="pic-logo" src="${esc(d.logo)}" alt="">` : ""}<b>${bdi(d.name)}</b><small>${[d.address, d.site, d.phone, d.reg && `${t("Registration number", "رقم السجل")}: ${d.reg}`].filter(Boolean).map((x) => `<span>${bdi(x)}</span>`).join("")}</small><hr><div class="pic-line"><span>${t("Customer", "العميل")}</span><span>${t("Name and Pi account", "الاسم وحساب Pi")}</span></div><div class="pic-line"><span>${t("Sample item", "منتج للمعاينة")} × 2</span><bdi>100 Pi</bdi></div><div class="pic-line total"><span>${t("Total paid", "إجمالي المدفوع")}</span><bdi>100 Pi</bdi></div></div>
    <p>${btn("preview", t("Download the whole invoice as a sample (PDF)", "تنزيل نموذج كامل للفاتورة (PDF)"), "ghost")}</p><p class="pic-hint">${approved ? t("After the approval, new invoices carry these details. Invoices already issued stay as they are.", "بعد الاعتماد تصدر الفواتير الجديدة بهذه البيانات، وتبقى الفواتير الصادرة كما هي.") : t("After the approval, each paid order gets its invoice by itself.", "بعد الاعتماد تصدر فاتورة لكل طلب مدفوع تلقائيًا.") + (waiting ? " " + t(`Paid orders waiting for their invoice: ${waiting}.`, `طلبات مدفوعة تنتظر فاتورتها: ${waiting}.`) : "")}</p><p id="pic-error" class="pic-msg bad" hidden></p>
    <div class="pic-acts">${btn("edit", t("Change the details", "تعديل البيانات"), "ghost")}${btn("approve", t("Approve the invoice", "اعتماد الفاتورة"))}</div>`);
  $("body").addEventListener("click", async (e) => {
    const el = e.target.closest("[data-own]"); if (!el || el.disabled) return; if (el.dataset.own === "edit") return askStore(d); el.disabled = true;
    try { if (el.dataset.own === "preview") await getInvoice("owner/store/preview", { version: d.version }); else { await api("owner/store/approve", { body: { version: d.version } }); closeWindow(true); say(t("The invoice is approved.", "تم اعتماد الفاتورة.")); await read(); } } catch (x) { bad(x); } el.disabled = false;
  });
}
function notice() {
  const i = state.invoices; if (!i || (i.approved && !i.pending)) return "";
  return `<div class="pic-msg"><p>${i.approved ? t("The store's new details wait for your approval. Until then invoices carry the earlier ones.", "بيانات المتجر الجديدة تنتظر اعتمادك. وحتى ذلك الحين تصدر الفواتير بالبيانات السابقة.") : t("No invoice is issued until you fill in the store's details and approve your invoice. Payments are not affected.", "لا تصدر أي فاتورة قبل كتابة بيانات المتجر واعتماد شكل الفاتورة. ولا يؤثر ذلك في الدفع.") + (i.waiting ? " " + t(`Paid orders waiting: ${i.waiting}.`, `طلبات مدفوعة تنتظر: ${i.waiting}.`) : "")}</p>${i.pending ? btn("look", t("Look and approve", "مراجعة واعتماد")) : btn("store", t("Fill in the details", "كتابة البيانات"))}</div>`;
}
const signPage = () => (window.PiCheckoutOptions || {}).signPage || "pi-sign.html";
/** The template may know how much of an order the store decided to give back: PiCheckoutOptions.owes(order) resolves to that amount in Pi, 0 when nothing was decided, null when it could not be read (the box then opens empty). */
async function askRefund(o, payment) {
  const p = o.payments.find((x) => x.payment === payment), key = crypto.randomUUID();      // one number for this window: two presses make one refund
  const ask = (window.PiCheckoutOptions || {}).owes, set = ask && !p.second ? await ask(o).catch(() => null) : 0, first = set === null ? "" : money(set > 0 && set < p.left ? set : p.left).replace(/[^\d.]/g, "");
  showWindow(t("Refund", "رد المبلغ"), `<form id="pic-refund"><p>${esc(o.id)} · ${bdi("@" + (o.username || "-"))}</p><div class="pic-field"><label>${t(`Amount in Pi, ${money(p.left)} at most`, `المبلغ بعملة Pi، بحد أقصى ${money(p.left)}`)}</label><input name="amount" dir="ltr" inputmode="decimal" value="${first}" required></div><div class="pic-field"><label>${t("Message to the customer (optional)", "رسالة للعميل (اختياري)")}</label><textarea name="message" maxlength="300"></textarea></div><p class="pic-hint">${t("The next page asks for the key of the app's wallet. Nothing is sent before you sign there.", "تطلب الصفحة التالية مفتاح محفظة التطبيق. لا يُرسل أي مبلغ قبل التوقيع هناك.")}</p><p id="pic-error" class="pic-msg bad" hidden></p><button class="pic-btn">${t("Continue", "متابعة")}</button></form>`);
  $("refund").addEventListener("submit", async (e) => {
    e.preventDefault(); const f = e.target, b = f.querySelector("button"); b.disabled = true;
    try { const { transfer: x } = await api("owner/refund", { body: { key, orderId: o.id, payment, amount: f.elements.amount.value.trim(), message: f.elements.message.value } }); if (x.status === "waiting") { location.assign(signPage() + "?id=" + encodeURIComponent(x.id) + "&lang=" + S.lang); return; } closeWindow(true); await read(); note = x.why ? says(x.why) : ""; draw(); }
    catch (err) { const m = $("error"); if (m) { m.textContent = why(err); m.hidden = false; } b.disabled = false; }
  });
}
const swap = (o) => { list = list.map((x) => (x.id === o.id ? o : x)); const open = [...root.querySelectorAll("details[open] summary bdi:first-child")].map((x) => x.textContent); draw(); root.querySelectorAll("details").forEach((d) => { if (open.includes(d.querySelector("summary bdi").textContent)) d.open = true; }); };

async function enter() { try { if (!inPiBrowser()) return signInOutside(); await signInInside(["username"]); note = ""; await read(); } catch (e) { say(why(e)); } }
async function act(el) {
  const id = el.dataset.id, o = list.find((x) => x.id === id);
  if (el.dataset.own === "in") return enter(); if (el.dataset.own === "out") { setUser(null); list = []; return draw(); } if (el.dataset.own === "more") return read(true); if (el.dataset.own === "refund") return askRefund(o, el.dataset.pay);
  if (el.dataset.own === "store") return askStore();
  try {
    if (el.dataset.own === "look") return preview(await api("owner/store"));
    if (el.dataset.own === "invoice") await getInvoice("owner/invoice", { orderId: id }); else if (el.dataset.own === "close") { if (confirm(t("Close this order as not paid? If the money shows up later, it is marked for a refund.", "إغلاق هذا الطلب كغير مدفوع؟ إذا ظهر المبلغ لاحقًا يُعلَّم للاسترداد."))) swap((await api("owner/close", { body: { orderId: id } })).order); }
    else if (el.dataset.own === "restock") { await api("owner/restock", { body: { orderId: id } }); await read(); } else if (el.dataset.own === "drop") { await api("owner/refund/cancel", { body: { id } }); await read(); }
  } catch (e) { say(why(e)); }
}
export async function mount() {
  const o = window.PiCheckoutOptions || {}; root = document.getElementById("pi-owner"); if (!root) return; S.lang = o.lang || document.documentElement.lang || "ar"; { const want = new URLSearchParams(location.search).get("find") || ""; if (/^[\w-]{1,60}$/.test(want)) state.q = want; } /* the store's dashboard opens one order here */ S.words = o.words || null; S.config = await api("config", { open: true });
  root.addEventListener("click", async (e) => { const el = e.target.closest("[data-own]"); if (!el || el.disabled) return; el.disabled = true; try { await act(el); } finally { el.disabled = false; } });
  root.addEventListener("submit", async (e) => {
    e.preventDefault(); const f = e.target; if (f.classList.contains("pic-find")) { state.status = f.elements.status.value; state.q = f.elements.q.value.trim(); return read(); }
    const b = f.querySelector("button"), was = list.find((x) => x.id === f.dataset.id); b.disabled = true;
    try { swap((await api("owner/status", { body: { orderId: was.id, status: f.elements.status.value, note: f.elements.note.value, updatedAt: was.updatedAt, ...(f.elements.tracking ? { carrier: f.elements.carrier.value, tracking: f.elements.tracking.value } : {}) } })).order); say(t("Saved.", "تم الحفظ.")); } catch (err) { say(why(err)); b.disabled = false; }
  });
  root.addEventListener("change", (e) => { if (e.target.name === "status" && e.target.closest(".pic-find")) e.target.form.requestSubmit(); });
  restoreUser(); const back = await answerOfPi(); if (back && back.problem) note = back.problem; onUser((u) => { if (!u) draw(); }); await read();
}
window.PiOwner = { language(lang, words = null) { S.lang = lang; S.words = words; if (root) draw(); }, refresh: () => read() };
mount().catch((e) => { console.error("Pi owner:", e); if (root) root.textContent = why(e); });

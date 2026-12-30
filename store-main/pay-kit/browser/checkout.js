/*
  The customer's part. The template calls window.PiCheckout; everything else is here: the form, the four steps of paying, the QR for a laptop, "My orders" and the receipt.
  Prices, delivery and totals are decided by the SERVER; the page only shows them. A payment starts inside Pi Browser only, and the wallet asks the customer to approve it there.
*/
import { $, S, Told, addressHtml, answerOfPi, api, closeWindow, esc, getInvoice, inPiBrowser, isPhone, money, onUser, piSdk, restoreUser, say, setUser, showWindow, signInInside, signInOutside, statusText, t, tab, usdText, when, why, windowOpen } from "./core.js";
import { bindContactFields, checkContactFields, contactFields, loadAddressData, positionNow, readContactFields } from "./address.js";
import { cents, clocks, keepAsking, priceHtml, rateLine, setRate, startPrices } from "./price.js";
import "./vendor/qrcode.js";      // gives window.QRCode

let cart = [], goods = [], shipping = null, draft = null, on = {};      // on: what the template gave with open()
let paying = false, order = null, token = null, timer = null, clock = null;
const tell = (name, ...a) => { try { if (on[name]) on[name](...a); document.dispatchEvent(new CustomEvent("picheckout:" + name, { detail: a[0] })); } catch (e) { console.error(e); } };
const btn = (act, text, kind = "") => `<button type="button" class="pic-btn ${kind}" data-pic-do="${act}">${text}</button>`;
const waiting = (o) => o.status === "awaiting_payment", settled = (o) => !waiting(o) && (o.status !== "cancelled" || o.refundNeeded);
keepAsking(() => paying || !!timer);

/* ---------------------------------------------------------------- sign-in */
let unfinished = null, signing = false;
/** A payment Pi says was never finished: completed or cancelled by the server, before anything else. */
async function finishOld() {
  if (!unfinished || !S.token) return; const p = unfinished; unfinished = null;
  try { const r = await api("payments/incomplete", { body: { paymentId: p.identifier, txid: p.transaction ? p.transaction.txid : null } }); if (r.action === "completed") say(r.order.refundNeeded ? refundText(r.order) : t(`A previous payment was completed. Order ${r.order.id}.`, `تم إكمال دفعة سابقة. الطلب ${r.order.id}.`)); }
  catch (e) { console.warn("Unfinished payment:", e); }
}
async function enter() { signing = true; try { await signInInside(["username", "payments", "wallet_address"], (p) => { if (p && p.identifier) { unfinished = p; if (!signing) finishOld(); } }); await finishOld(); } finally { signing = false; } }
/** true when somebody is signed in. On a laptop it leaves for Pi's page, and comes back to `after`. */
async function need(after) {
  if (S.token) return true;
  try { if (!inPiBrowser()) { signInOutside(after); return false; } await enter(); return true; } catch (e) { console.error("Pi sign-in:", e); say(e instanceof Told ? e.message : t("Pi sign-in failed. Please try again.", "فشل تسجيل الدخول عبر Pi. يُرجى المحاولة مرة أخرى.")); return false; }
}

/* --------------------------------------------------------------- the form */
const sub = () => cents(goods.reduce((n, g) => n + g.usd * g.qty, 0)), sent = () => goods.some((g) => g.shippable), wayPrice = (w) => (w.freeOver != null && sub() >= w.freeOver ? 0 : w.usd), way = () => (sent() ? S.config.shipping.find((w) => w.id === shipping) : null);
const total = () => cents(sub() + (way() ? wayPrice(way()) || 0 : 0));
const priceOrFree = (n) => (n == null ? "-" : n === 0 ? t("Free", "مجاني") : usdText(n));
async function readCart() {
  const { items } = await api("cart", { open: true, body: { items: cart } }), gone = items.filter((i) => i.gone || i.left < 1), less = items.filter((i) => !i.gone && i.left > 0 && i.qty > i.left);
  goods = items.filter((i) => !i.gone && i.left > 0).map((i) => ({ ...i, qty: Math.min(i.qty, i.left) })); cart = goods.map(({ id, qty }) => ({ id, qty }));
  return gone.length || less.length ? t("Something in your cart is no longer available, or fewer pieces are left. Please look at the list.", "بعض ما في السلة لم يعد متاحًا أو نقصت كميته. يُرجى مراجعة القائمة.") : "";
}
async function openForm() {
  if (paying) return; if (!cart.length) return say(t("Your cart is empty.", "السلة فارغة.")); if (!(await need({ items: cart }))) return; showWindow(t("Checkout", "إتمام الشراء"), `<p class="pic-hint">${t("Loading…", "جاري التحميل…")}</p>`);
  let note = ""; try { const [n, mine] = await Promise.all([readCart(), api("details").catch(() => ({ details: {} })), loadAddressData()]); note = n; draft = draft || mine.details; if (on.country && (draft || {}).countryCode !== on.country) draft = { ...draft, countryCode: on.country, regionCode: "" }; } catch (e) { closeWindow(true); return say(why(e)); }
  if (!goods.length) { closeWindow(true); return say(note); } shipping = sent() ? (S.config.shipping[0] || {}).id : null; drawForm(note);
}
function drawForm(note) {
  const ar = S.lang === "ar", ship = sent();
  showWindow(t("Checkout", "إتمام الشراء"), `<form id="pic-form" novalidate><div class="pic-cols"><div>
    <h3>${t("Your details", "بياناتك")}</h3>${contactFields(draft || {}, { address: ship })}
    ${ship ? `<div class="pic-field"><label>${t("Delivery notes (optional)", "ملاحظات التوصيل (اختياري)")}</label><textarea name="notes" maxlength="300">${esc((draft || {}).notes)}</textarea></div>` : ""}
    <label class="pic-check"><input type="checkbox" name="save" checked><span>${t("Save these details for my next order", "حفظ هذه البيانات لطلبي القادم")}</span></label>
    ${ship ? `<h3>${t("Shipping method", "طريقة الشحن")}</h3>` + S.config.shipping.map((w) => `<label class="pic-way"><input type="radio" name="way" value="${esc(w.id)}" ${w.id === shipping ? "checked" : ""}><span><b>${esc(ar ? w.nameAr : w.nameEn)}</b><small>${t(`About <bdi>${esc(w.days)}</bdi> business days. The time is an estimate.`, `نحو <bdi>${esc(w.days)}</bdi> يوم عمل، والمدة تقديرية.`)}</small></span><b>${priceOrFree(wayPrice(w))}</b></label>`).join("")
    : `<p class="pic-msg">${t("Nothing in your cart needs delivery.", "لا يحتاج ما في السلة إلى توصيل.")}</p>`}
    </div><aside id="pic-sum"></aside></div><p id="pic-error" class="pic-msg bad" role="alert" ${note ? "" : "hidden"}>${esc(note)}</p>
    <button type="submit" class="pic-btn" id="pic-go">${t("Continue to payment", "المتابعة إلى الدفع")}</button><p class="pic-hint mid">${t("Payment is approved inside your Pi Wallet, in Pi Browser.", "تتم الموافقة على الدفع داخل محفظة Pi في متصفح Pi.")}</p></form>`, { wide: true });
  const form = $("form"); drawSum(); bindContactFields(form); form.addEventListener("submit", place); form.addEventListener("change", (e) => { if (e.target.name === "way") { shipping = e.target.value; drawSum(); } });
  form.addEventListener("input", () => { draft = { ...readContactFields(form), notes: form.elements.notes ? form.elements.notes.value : "" }; });      // closed by mistake and opened again: nothing has to be written twice
}
function drawSum(was = new Map()) {
  $("sum").innerHTML = `<h3>${t("Order summary", "ملخص الطلب")}</h3>${goods.map((g) => `<div class="pic-line"><span>${esc(g.name)} × ${g.qty}</span><span>${was.has(g.id) && was.get(g.id) !== g.usd ? `<s>${usdText(was.get(g.id) * g.qty)}</s> ` : ""}${usdText(cents(g.usd * g.qty))}</span></div>`).join("")}
    ${sent() ? `<div class="pic-line"><span>${t("Shipping", "الشحن")}</span><span>${way() ? priceOrFree(wayPrice(way())) : "-"}</span></div>` : ""}<div class="pic-line total"><span>${t("Total", "الإجمالي")}</span>${priceHtml(total())}</div>${rateLine()}
    ${sent() ? `<p class="pic-hint">${t("Customs duties and import taxes, if your country charges any, are paid by the customer. They are not part of this total.", "الرسوم الجمركية وضرائب الاستيراد، إن فرضتها دولتك، يتحملها العميل، وليست ضمن هذا الإجمالي.")}</p>` : ""}`;
}
async function place(e) {
  e.preventDefault(); const form = $("form"), bad = $("error"), go = $("go"); bad.hidden = true; if (!checkContactFields(form)) return; go.disabled = true; go.textContent = t("Creating your order…", "جاري إنشاء طلبك…");
  try {
    const r = await api("orders", { body: { items: cart, customer: { ...readContactFields(form), notes: form.elements.notes ? form.elements.notes.value : "" }, location: positionNow() || undefined, shippingId: shipping || undefined, seenUsd: total(), saveDetails: form.elements.save.checked } });
    cart = []; draft = null; tell("ordered", r.order); if (r.back && r.back.length) { tell("back", r.back); say(t("Your earlier unpaid order was replaced by this one.", "حلّ هذا الطلب محل طلبك السابق غير المدفوع.")); } if (!windowOpen()) return say(t("Your order is saved in My orders. You can pay it there.", "طلبك محفوظ في «طلباتي»، ويمكنك دفعه من هناك.")); start(r.order);
  } catch (err) {
    let text = why(err);
    if (err.status === 412) try { const was = new Map(goods.map((g) => [g.id, g.usd])), at = clocks(); S.config = await api("config", { open: true }); setRate(S.config.rate, at); const note = await readCart(); drawSum(was); text = note || t(`The price changed. The total is now ${usdText(total())}. If you agree, press the button again.`, `تغيّر السعر. الإجمالي الآن ${usdText(total())}. للموافقة يُرجى الضغط على الزر مرة أخرى.`); } catch (x) { text = why(x); }
    if ($("error")) { bad.textContent = text; bad.hidden = false; bad.scrollIntoView({ block: "center" }); } else say(text);
  } finally { go.disabled = false; go.textContent = t("Continue to payment", "المتابعة إلى الدفع"); }
}

/* ----------------------------------------------------------------- paying */
const STEPS = () => [t("Creating your payment", "جاري إنشاء الدفع"), t("Approving your order", "جاري اعتماد طلبك"), t("Confirm the payment in your Pi Wallet", "تأكيد الدفع في محفظة Pi"), t("Verifying your payment", "جاري التحقق من الدفع")];
const refundText = (o) => (o.status !== "cancelled" ? t(`Order ${o.id} was paid twice. We will refund the extra payment.`, `الطلب ${o.id} دُفع مرتين. سنعيد إليك المبلغ الزائد.`) : t(`Your payment for order ${o.id} arrived after the order was cancelled. We will refund you.`, `وصلت دفعة الطلب ${o.id} بعد إلغائه. سنعيد إليك المبلغ.`));
const temporary = (e) => !e.status || e.status >= 500;      // no answer at all, or a problem on the server's side
function stopWatch() { clearInterval(timer); clearInterval(clock); timer = clock = null; }
const step = (n, state) => { const li = $("step" + n); if (li) { li.className = state; li.firstChild.textContent = state === "done" ? "✓" : state === "error" ? "!" : String(n); } };
const message = (text, kind = "") => { const m = $("message"); if (m) { m.className = "pic-msg " + kind; m.textContent = text; } };
function drawSteps(line) { stopWatch(); showWindow(t("Payment", "الدفع"), `<p class="pic-hint" id="pic-line"><bdi>${esc(line)}</bdi></p><ol class="pic-steps">${STEPS().map((x, i) => `<li id="pic-step${i + 1}"><span>${i + 1}</span><span>${x}</span></li>`).join("")}</ol><p id="pic-message" class="pic-msg" role="status"></p><div id="pic-acts"></div>`, { locked: () => paying, closed: () => { tab.set("place", null); } }); }
/** payable: it can still be paid. Without it the button only asks the server again, and never pays. */
function acts(payable) { const a = $("acts"); if (a) a.innerHTML = payable ? btn("pay", t("Pay now", "ادفع الآن")) + btn("cancel", t("Cancel the order", "إلغاء الطلب"), "ghost") + `<button type="button" class="pic-btn ghost" data-pic-close>${t("Pay later", "الدفع لاحقًا")}</button>` : btn("again", t("Check again", "تحقق مرة أخرى")); }
function start(o) { order = o; token = o.payToken || token; if (inPiBrowser()) return payHere(o); return o.payToken ? qr(o) : renew(); }

async function payHere(o) {
  if (paying) return; if (!inPiBrowser()) return renew();      // no payment ever starts outside Pi Browser
  const who = S.user && S.user.uid; paying = true; let created = false, stop = () => {}; drawSteps(o.id); step(1, "active"); message(t("Please keep this page open until the payment is finished.", "يُرجى إبقاء الصفحة مفتوحة حتى انتهاء الدفع."));
  try {
    await enter(); if (who && S.user.uid !== who) { paying = false; closeWindow(true); say(t("Another Pi account is signed in now. Please open your order from My orders.", "تم الدخول بحساب Pi آخر. يُرجى فتح الطلب من «طلباتي».")); return; }
    const { order: now, paymentSent } = await api("orders/quote", { body: { orderId: o.id } }); if (paymentSent || !waiting(now)) { paying = false; return result(now, !!paymentSent); }      // it was the old payment of this very order: the wallet is not opened again
    order = now; $("line").innerHTML = `<bdi>${esc(now.id)}</bdi> · <b>${money(now.total)}</b> · ${usdText(now.usd)}`; tab.set("place", { orderId: o.id, uid: S.user.uid, at: Date.now() });      // the wallet opens next, and the page may be loaded again after it
    const Pi = await piSdk(), done = await new Promise((ok, no) => {
      stop = watch(o.id, ok); const fail = (e, more) => no(Object.assign(e, more));
      try {
        Pi.createPayment({ amount: now.total, memo: `${S.config.storeName} ${o.id}`, metadata: { orderId: o.id } }, {
          onReadyForServerApproval: async (paymentId) => {
            created = true; step(1, "done"); step(2, "active");
            try { await api("payments/approve", { body: { paymentId } }); step(2, "done"); step(3, "active"); message(t("Confirm the amount in your Pi Wallet window.", "يُرجى تأكيد المبلغ في نافذة محفظة Pi.")); }
            catch (e) { if (temporary(e)) console.warn("Pi asks again by itself:", e); else no(e); }      // Pi calls this again about every 10 seconds until its own timer ends
          },
          onReadyForServerCompletion: async (paymentId, txid) => {
            step(2, "done"); step(3, "done"); step(4, "active"); message(t("Payment sent. Verifying it with Pi…", "تم إرسال الدفع. جاري التحقق عبر Pi…"));
            try { ok(await api("payments/complete", { body: { paymentId, txid } })); } catch (e) { if (temporary(e)) console.warn("Pi asks again by itself:", e); else fail(e, { payment: { identifier: paymentId, transaction: { txid } } }); }
          },
          onCancel: () => fail(new Error("cancelled"), { cancelled: true }), onError: (e, payment) => fail(new Error((e && e.message) || "Payment error"), { payment }),
        });
      } catch (e) { no(e); }
    });
    paying = false; result(done.order, false);
  } catch (e) { paying = false; await failed(e, o, created); } finally { stop(); paying = false; }
}
/** While the wallet is open, and when the customer comes back to the page: the server says whether the order is paid, even if Pi's own answer was lost. */
function watch(id, paid) {
  let busy = false; const ask = async (withPi) => { if (busy || document.hidden) return; busy = true; try { const { order: o } = await (withPi ? api("orders/check", { body: { orderId: id } }) : api("orders", { query: { o: id } })); if (settled(o)) paid({ order: o }); } catch (e) { console.warn("Order check:", e); } finally { busy = false; } };
  const back = () => ask(true), every = setInterval(() => ask(false), 5000); document.addEventListener("visibilitychange", back); return () => { clearInterval(every); document.removeEventListener("visibilitychange", back); };
}
async function failed(e, o, created) {
  const p = e.payment; let unpaid = false; if (!e.cancelled) console.error("Payment:", e);
  if (p && p.identifier && p.transaction && p.transaction.txid) try { message(t("Checking your payment with Pi…", "جاري التحقق من دفعتك مع Pi…")); const r = await api("payments/incomplete", { body: { paymentId: p.identifier, txid: p.transaction.txid } }); if (r.action === "completed") return result(r.order, false); } catch (x) { console.error("Recovery:", x); }
  if (!e.cancelled) try { const r = await api("orders/check", { body: { orderId: o.id } }); if (r.paymentSent || !waiting(r.order)) return result(r.order, r.paymentSent); unpaid = true; } catch (x) { console.warn("Order check:", x); }
  const at = [4, 3, 2, 1].find((n) => ($("step" + n) || {}).className === "active") || 1; step(at, "error"); tab.set("place", null); const told = e instanceof Told ? why(e) + " " : "";
  if (e.cancelled) message(t("Payment cancelled. Your order is saved in My orders, and you can pay it within 24 hours.", "تم إلغاء الدفع. طلبك محفوظ في «طلباتي»، ويمكنك دفعه خلال 24 ساعة."));
  else if (unpaid && !created && !(p && p.identifier)) message((told || t("Payment is not available at the moment. ", "الدفع غير متاح حاليًا. ")) + t("No amount was taken. Your order is saved in My orders.", "لم يُخصم أي مبلغ. طلبك محفوظ في «طلباتي»."));      // no wallet can send before the server approves, and Pi never got as far as asking for that
  else message(told + t("If Pi already took the payment, do not pay again: open the store again and the order finishes by itself.", "إذا خصمت Pi المبلغ فيُرجى عدم الدفع مرة أخرى. عند إعادة فتح المتجر يكتمل الطلب تلقائيًا."), "bad");
  acts(true);
}
/** What the server says about an order, shown as it is. */
function result(o, paymentSent) {
  order = o; if (settled(o)) return paidView(o); drawSteps(o.id);
  if (!waiting(o)) { step(1, "error"); message(t("This order was cancelled or expired.", "تم إلغاء هذا الطلب أو انتهت مهلته.")); $("acts").innerHTML = ""; return; }
  if (paymentSent) { step(4, "active"); message(t("Your payment was sent, but Pi's confirmation has not reached the store. Do not pay again. The store asks Pi by itself and finishes your order.", "أُرسلت دفعتك، لكن تأكيد Pi لم يصل إلى المتجر. يُرجى عدم الدفع مرة أخرى. يسأل المتجر Pi تلقائيًا ويُكمل الطلب.")); return acts(false); }
  if (!inPiBrowser()) return renew(); message(t("This order is not paid yet.", "لم يُدفع هذا الطلب بعد.")); acts(true);
}
async function look(id) {
  drawSteps(id); step(4, "active"); message(t("Checking your order…", "جاري التحقق من طلبك…"));
  try { if (inPiBrowser()) await enter(); const r = await api("orders/check", { body: { orderId: id } }); result(r.order, r.paymentSent); } catch (e) { order = { id }; step(4, "error"); message(why(e), "bad"); acts(false); }
}
async function cancel(o) {
  if (!o || paying) return false; try { await api("orders/cancel", { body: { orderId: o.id } }); tell("back", o.items.map(({ id, qty }) => ({ id, qty }))); say(t("The order was cancelled. No payment was taken.", "تم إلغاء الطلب. لم يُدفع أي مبلغ.")); return true; } catch (e) { say(why(e)); return false; }
}

/* ---------------------------------------------------- a laptop, or another browser on the phone */
/*
  Pi has no link that opens the wallet from another browser: a payment is asked for by Pi's script inside Pi Browser only. So the code (or the button on a phone) opens THIS order inside
  Pi Browser. It carries the order's number and a word that works for 30 minutes, and the server still gives the order only to the Pi account that made it.
*/
const link = (o) => (S.config.pinetUrl || location.origin).replace(/\/+$/, "") + (S.config.pinetUrl ? "/" : location.pathname) + "?" + new URLSearchParams({ pay: o.id, t: token || "" });
function qr(o) {
  stopWatch(); order = o; const move = isPhone() && !!S.config.pinetUrl, url = link(o);
  showWindow(move ? t("Pay in Pi Browser", "الدفع من متصفح Pi") : t("Pay with your phone", "الدفع من هاتفك"), `<div class="pic-qr"><p class="pic-hint"><bdi>${esc(o.id)}</bdi></p>${priceHtml(o.usd)}<p class="pic-hint">${t("The amount in Pi is worked out on the phone at the price of that moment, and your Pi Wallet shows it before you approve.", "يُحسب المبلغ بعملة Pi على الهاتف بسعر تلك اللحظة، وتعرضه محفظة Pi قبل الموافقة.")}</p>
    ${move ? `<p class="pic-msg">${t("You will move to Pi Browser, where this same order opens ready to pay. Use the same Pi account.", "ستنتقل إلى متصفح Pi، حيث يفتح هذا الطلب نفسه جاهزًا للدفع. يُرجى استخدام حساب Pi نفسه.")}</p><a class="pic-btn" href="${esc(url)}">${t("Open Pi Browser", "فتح متصفح Pi")}</a>`
      : `<div id="pic-code"></div><p>${t("Point your phone's camera at the code and open the link. The order opens in Pi Browser, and your Pi Wallet asks you to approve. Use the same Pi account.", "وجّه كاميرا الهاتف نحو الرمز وافتح الرابط. يفتح الطلب في متصفح Pi، وتطلب محفظتك الموافقة. يُرجى استخدام حساب Pi نفسه.")}</p>`}
    <p class="pic-msg" role="status">${t("Waiting for your payment…", "بانتظار دفعك…")} <b id="pic-left"></b></p>${S.config.pinetUrl ? "" : `<p class="pic-hint">${t("If the link opens in another browser, copy it and open it in Pi Browser.", "إذا فُتح الرابط في متصفح آخر، يُرجى نسخه وفتحه في متصفح Pi.")}</p>`}
    <div class="pic-acts">${btn("copy", t("Copy link", "نسخ الرابط"), "ghost")}<span id="pic-new" hidden>${btn("renew", t("Create a new code", "إنشاء رمز جديد"))}</span>${btn("cancel", t("Cancel the order", "إلغاء الطلب"), "ghost")}<button type="button" class="pic-btn ghost" data-pic-close>${t("Pay later", "الدفع لاحقًا")}</button></div></div>`, { closed: stopWatch });
  if (!move) new window.QRCode($("code"), { text: url, width: 210, height: 210 });
  const ends = o.payTokenExp || Date.now() + 1800000, tick = () => { const left = Math.max(0, ends - Date.now()), el = $("left"); if (!el) return stopWatch(); el.textContent = left ? `${Math.floor(left / 60000)}:${String(Math.floor((left % 60000) / 1000)).padStart(2, "0")}` : t("expired", "انتهى"); if (!left) { clearInterval(clock); $("new").hidden = false; } };
  clock = setInterval(tick, 1000); tick();
  timer = setInterval(async () => { if (document.hidden) return; try { const { order: now } = await api("orders", { query: { o: o.id } }); if (timer && !waiting(now)) result(now, false); } catch (e) { if (e.status === 401) { closeWindow(true); say(why(e)); } } }, 2500);
}
async function renew() { try { const { order: o } = await api("orders/renew", { body: { orderId: order.id } }); token = o.payToken; qr(o); } catch (e) { say(why(e)); } }

/* ---------------------------------------------------------------- the receipt */
const amountOf = (o) => (o.txid ? `${money(o.total)} <small>${usdText(o.usd)}</small>` : usdText(o.usd));
function receipt(o) {
  const c = o.customer || {}, paid = !!o.txid, line = (i) => (paid ? money(i.lineTotal) : usdText(cents(i.usd * i.qty)));
  return `${o.items.map((i) => `<div class="pic-item">${i.img ? `<img src="${esc(i.img)}" alt="">` : ""}<span>${esc(i.name)} × ${i.qty}</span><b>${line(i)}</b></div>`).join("")}
    ${o.shipping ? `<div class="pic-line"><span>${t("Shipping", "الشحن")} (${esc(S.lang === "ar" ? o.shipping.nameAr : o.shipping.nameEn)})</span><span>${o.shipping.usd === 0 ? t("Free", "مجاني") : paid ? money(o.shipping.price) : usdText(o.shipping.usd)}</span></div>` : ""}
    <div class="pic-line total"><span>${paid ? t("Paid", "المدفوع") : t("Total", "الإجمالي")}</span><span>${amountOf(o)}</span></div>
    ${o.invoice ? `<div class="pic-line"><span>${t("Invoice", "الفاتورة")} <bdi>${esc(o.invoice.no)}</bdi></span><button type="button" class="pic-link" data-pic-do="invoice" data-id="${esc(o.id)}">${t("Download PDF", "تنزيل PDF")}</button></div>` : o.invoiceWaits ? `<p class="pic-hint">${t("The invoice appears here once the store issues it.", "تظهر الفاتورة هنا بعد أن يصدرها المتجر.")}</p>` : ""}
    ${paid ? `<div class="pic-line"><span>${t("Paid on", "تاريخ الدفع")}</span><bdi>${when(o.paidAt)}</bdi></div><div class="pic-line"><span>${t("Transaction", "رقم المعاملة")}</span><bdi class="pic-code">${esc(o.txid)}</bdi></div>` : ""}
    ${(o.extraPayments || []).map((x) => `<div class="pic-line"><span>${t("Second payment", "دفعة ثانية")}</span><span>${money(x.amount)}</span></div>`).join("")}${(o.refunds || []).map((r) => `<div class="pic-line"><span>${t("Refunded", "مبلغ مسترد")} <bdi>${when(r.at)}</bdi>${r.message ? `<br><small>${esc(r.message)}</small>` : ""}</span><b>${money(r.amount)}</b></div>`).join("")}
    ${o.tracking ? `<div class="pic-line"><span>${t("Tracking number", "رقم التتبع")} ${esc(o.tracking.carrier)}</span><bdi class="pic-code">${esc(o.tracking.number)}</bdi></div>` : ""}${o.shipping ? `<p class="pic-hint">${t("Deliver to", "التوصيل إلى")}: ${addressHtml(c, true)}</p>` : ""}`;
}
function paidView(o) {
  stopWatch(); tab.set("place", null); token = null; if (o.status === "cancelled") { showWindow(t("Payment", "الدفع"), `<p class="pic-msg">${esc(refundText(o))}</p>`); return; }
  showWindow(t("Payment received", "تم استلام الدفع"), `<div class="pic-done">✓</div><p class="mid">${t(`Thank you. Order <bdi>${esc(o.id)}</bdi> is confirmed.`, `شكرًا لك. تم تأكيد الطلب <bdi>${esc(o.id)}</bdi>.`)}</p>${o.refundNeeded ? `<p class="pic-msg">${esc(refundText(o))}</p>` : ""}${receipt(o)}<div class="pic-acts">${btn("orders", t("My orders", "طلباتي"), "ghost")}<button type="button" class="pic-btn" data-pic-close>${t("Continue shopping", "متابعة التسوق")}</button></div>`); tell("paid", o);
}
let mine = [];
async function openOrders() {
  if (paying || !(await need({ orders: true }))) return; showWindow(t("My orders", "طلباتي"), `<p class="pic-hint">${t("Loading…", "جاري التحميل…")}</p>`, { wide: true });
  try { mine = (await api("orders")).orders; } catch (e) { closeWindow(true); return say(why(e)); } if (!$("body")) return;
  $("body").innerHTML = mine.length ? mine.map((o, n) => `<details class="pic-order" ${n ? "" : "open"}><summary><bdi>${esc(o.id)}</bdi><span class="pic-tag ${o.refunded ? "refunded" : o.status}">${statusText(o)}</span><small>${when(o.createdAt)}</small></summary>${o.refundNeeded && !o.refunded ? `<p class="pic-msg">${esc(refundText(o))}</p>` : ""}${receipt(o)}${waiting(o) ? `<div class="pic-acts"><button type="button" class="pic-btn" data-pic-do="pay-order" data-id="${esc(o.id)}">${t("Pay now", "ادفع الآن")}</button><button type="button" class="pic-btn ghost" data-pic-do="cancel-order" data-id="${esc(o.id)}">${t("Cancel the order", "إلغاء الطلب")}</button></div>` : ""}</details>`).join("") : `<p>${t("You have no orders yet.", "لا توجد طلبات بعد.")}</p>`;
}

document.addEventListener("click", async (e) => {
  const el = e.target.closest("[data-pic-do]"); if (!el || el.disabled) return; const act = el.dataset.picDo, one = mine.find((o) => o.id === el.dataset.id); el.disabled = true;
  try {
    if (act === "pay") await payHere(order); else if (act === "again") await look(order.id); else if (act === "renew") await renew(); else if (act === "orders") await openOrders(); else if (act === "pay-order") start(one);
    else if (act === "cancel") { if (await cancel(order)) closeWindow(true); } else if (act === "cancel-order") { if (await cancel(one)) await openOrders(); }
    else if (act === "invoice") { try { await getInvoice("invoice/link", { orderId: el.dataset.id }); } catch (x) { say(why(x)); } }
    else if (act === "copy") { try { await navigator.clipboard.writeText(link(order)); say(t("The link was copied.", "تم نسخ الرابط.")); } catch { say(link(order)); } }
  } finally { el.disabled = false; }
});

/* ------------------------------------------------------------ for the template */
let started = null;
const api_ = {
  /** Called once by itself. The template may give options before it: window.PiCheckoutOptions = { lang: "en" }. */
  ready: () => started,
  /** items: [{ id, qty }]. events: { ordered(order), paid(order), back(items) } */
  async open(items, events = {}) { await started; cart = (items || []).map((i) => ({ id: String(i.id), qty: Number(i.qty) || 1 })); on = events; return openForm(); },
  async orders() { await started; return openOrders(); },
  async signIn() { await started; return need(null); },
  signOut() { draft = null; mine = []; setUser(null); },
  user: () => S.user && { username: S.user.username },
  onUser: (f) => { onUser((u) => f(u && { username: u.username })); if (S.user) f({ username: S.user.username }); },
  language(lang, words = null) { S.lang = lang; S.words = words; },
  /** A price in dollars with the live price in Pi under it, as HTML. */
  price: (usd) => priceHtml(usd),
  money, usdText,
};
window.PiCheckout = api_;
started = (async () => {
  const o = window.PiCheckoutOptions || {}; S.lang = o.lang || document.documentElement.lang || "ar"; S.words = o.words || null; on = o;
  const at = clocks(); S.config = await api("config", { open: true }); setRate(S.config.rate, at); startPrices(); restoreUser(); return S.config;
})();
started.then(async () => {
  const back = await answerOfPi(); if (back && back.problem) return say(back.problem); const q = new URLSearchParams(location.search), id = q.get("pay"), after = back && back.after;
  if (id) {      // opened from the code: this order, ready to pay
    const word = q.get("t") || ""; q.delete("pay"); q.delete("t"); history.replaceState(history.state, "", location.pathname + (q.size ? "?" + q : "")); if (!inPiBrowser()) return say(t("Please open this link in Pi Browser.", "يُرجى فتح هذا الرابط في متصفح Pi."));
    if (!(await need(null))) return; try { const { order: o } = await api("orders", { query: { o: id, t: word } }); order = o; if (waiting(o)) payHere(o); else result(o, false); } catch (e) { say(why(e)); } return;
  }
  const p = tab.get("place"); if (p && Date.now() - p.at < 1800000 && S.user && S.user.uid === p.uid) return look(p.orderId);      // the wallet was open when the page was loaded again
  if (after && after.items) { cart = after.items; return openForm(); } if (after && after.orders) return openOrders();
}).catch((e) => console.error("Pi checkout:", e));

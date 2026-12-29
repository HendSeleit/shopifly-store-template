import { signTransfer } from "./signing.js";
import { S, api, esc, inPiBrowser, money, restoreUser, t, why } from "./core.js";

/*
  pi-sign.html: the only page with a box for the key of the app's wallet. It is a page of its own so that no code from outside runs beside the box: no Pi script, no fonts, no other library, and its
  Content-Security-Policy lets it talk to this store's server only. The box is emptied in the same moment "Sign" is pressed, before anything is asked of the server. It is emptied too when the page is left,
  hidden, opened again, or left alone for two minutes. Only the signed transaction leaves the device. The key is never kept, sent, logged, or put in a message.
  What a page cannot do: clear a keyboard's own clipboard history, or a password a browser was told to save.
*/
const $ = (id) => document.getElementById(id), id = new URLSearchParams(location.search).get("id"); let transfer = null, network = "", busy = false, timer = null, idle = null, pasted = false;
const TEXT = {
  changed: ["The transaction is not the one shown here. Nothing was signed.", "المعاملة لا تطابق المعروض هنا. لم يتم التوقيع."], not_a_key: ["This is not a wallet key. A wallet key starts with S and has 56 letters and numbers.", "هذا ليس مفتاح محفظة. يبدأ مفتاح المحفظة بحرف S ويتكون من 56 حرفًا ورقمًا."],
  other_wallet: ["This key belongs to another wallet. Only the key of the app's wallet is accepted.", "هذا المفتاح لمحفظة أخرى. يُقبل مفتاح محفظة التطبيق فقط."], op_underfunded: ["The app's wallet does not have enough Pi.", "رصيد محفظة التطبيق لا يكفي."], tx_insufficient_balance: ["The app's wallet does not have enough Pi.", "رصيد محفظة التطبيق لا يكفي."],
  op_no_destination: ["The customer's wallet is not active on this network yet.", "محفظة العميل غير مفعّلة على هذه الشبكة بعد."], tx_too_late: ["The time for signing ended. Please try again.", "انتهت مهلة التوقيع. يُرجى المحاولة مرة أخرى."], tx_bad_seq: ["Another transfer went out of the app's wallet at the same moment. Please wait 6 minutes, then try again.", "خرج تحويل آخر من محفظة التطبيق في اللحظة نفسها. يُرجى الانتظار 6 دقائق ثم المحاولة مرة أخرى."],
};
const say = (text, kind = "") => { const m = $("signMsg"); m.textContent = text; m.className = "pic-msg " + kind; m.hidden = !text; };
const wipe = () => { $("signKey").value = ""; clearTimeout(idle); }, lock = (v) => { $("signKey").disabled = $("signBtn").disabled = v; };
/** A pasted key is also in the device's clipboard: something else is put in its place. Not every browser allows it, so the person is told. */
async function clearClipboard() {
  if (!pasted) return ""; pasted = false; try { await navigator.clipboard.writeText("-"); return t("The copied key was cleared from the clipboard.", "مُسح المفتاح المنسوخ من الحافظة."); } catch { return t("The key may still be in the clipboard. Copy any other word to replace it.", "قد يكون المفتاح ما زال في الحافظة. يُرجى نسخ أي كلمة أخرى ليحل محله."); }
}
function draw() {
  const x = transfer; $("signFacts").innerHTML = [[t("To", "إلى"), "@" + (x.username || "-")], [t("Order", "الطلب"), x.kind === "gift" ? "" : x.orderId], [t("Kind", "النوع"), x.kind === "gift" ? t("Gift", "هدية") : ""], [t("Amount", "المبلغ"), money(x.amount)], [t("Message", "الرسالة"), x.message], [t("Network", "الشبكة"), network], [t("Transaction", "رقم المعاملة"), x.txid]].filter(([, v]) => v).map(([k, v]) => `<div class="pic-line"><span>${k}</span><bdi class="pic-code">${esc(v)}</bdi></div>`).join("");
  const open = x.status === "waiting" && !x.sent && inPiBrowser(); $("signBox").hidden = !open; lock(!open || busy);
  if (x.status === "arrived") return say(t("It arrived ✓", "وصل المبلغ إلى العميل ✓"), "good"); if (x.status !== "waiting") return say(t("This transfer is cancelled. Nothing was sent.", "هذه العملية ملغاة. لم يُرسل أي مبلغ."));
  if (x.sent) return say(t("The customer got it. Pi is still recording it.", "وصل المبلغ إلى العميل. ما زالت Pi تسجّل العملية."), "good"); if (!open) return say(t("Sending works inside Pi Browser only.", "الإرسال متاح داخل متصفح Pi فقط."));
}
const look = async () => { transfer = (await api("owner/refund", { query: { id } })).transfer; };
/** Asks again until the public network has answered: arrived, or not. */
function follow() { clearInterval(timer); timer = setInterval(async () => { if (document.hidden) return; try { await look(); if (transfer.status !== "waiting") { clearInterval(timer); busy = false; draw(); } } catch (e) { console.warn("look:", e.message); } }, 5000); }
async function sign() {
  if (busy || !transfer) return; let key = $("signKey").value.trim(); wipe(); if (!key) return say(t("Write the key of the app's wallet first.", "يُرجى كتابة مفتاح محفظة التطبيق أولًا."), "bad");
  busy = true; lock(true); let signed = null, wrong = ""; const cleared = clearClipboard();
  try {
    say(t("Preparing the transfer…", "جارٍ تجهيز العملية…")); const shown = transfer.amount, ready = await api("owner/refund/approve", { body: { id } }); if (!transfer.paymentId) await look();
    try { if (transfer.amount !== shown) throw Object.assign(new Error(), { code: "changed" }); signed = signTransfer({ xdr: ready.xdr, chainName: network, want: { amount: shown, fee: ready.fee, paymentId: transfer.paymentId }, key }); } catch (e) { wrong = t(...(TEXT[e.code] || ["Signing did not work. Nothing was sent.", "لم يتم التوقيع. لم يُرسل أي مبلغ."])); }
  } catch (e) { wrong = why(e); }
  key = null; $("signClip").textContent = await cleared; if (!signed) { busy = false; lock(false); return say(wrong, "bad"); }
  try {
    say(t("Signed. Sending…", "تم التوقيع. جارٍ الإرسال…")); const r = await api("owner/refund/send", { body: { id, xdr: signed } }); transfer = r.transfer;
    if (r.refused) { busy = false; lock(false); return say(TEXT[r.refused] ? t(...TEXT[r.refused]) : t("Pi's network refused it. Nothing was sent. Code: ", "رفضتها شبكة Pi. لم يُرسل أي مبلغ. الرمز: ") + r.refused, "bad"); }
    if (transfer.status === "arrived" || transfer.sent) { busy = false; draw(); if (transfer.status !== "arrived") follow(); return; } throw new Error("waiting");
  } catch { say(t("It was sent, and Pi's network has not confirmed it yet. Do not sign again: this page looks for it.", "تم الإرسال، ولم تؤكده شبكة Pi بعد. يُرجى عدم التوقيع مرة أخرى: تبحث هذه الصفحة عنه تلقائيًا.")); follow(); }
}
S.lang = new URLSearchParams(location.search).get("lang") || "ar"; document.documentElement.lang = S.lang; document.documentElement.dir = S.lang === "ar" ? "rtl" : "ltr";
document.querySelectorAll("[data-en]").forEach((el) => { el.textContent = t(el.dataset.en, el.dataset.ar); }); wipe(); lock(true);
$("signBtn").addEventListener("click", sign); $("signKey").addEventListener("keydown", (e) => { if (e.key === "Enter") sign(); }); $("signKey").addEventListener("paste", () => { pasted = true; });
$("signKey").addEventListener("input", () => { clearTimeout(idle); idle = setTimeout(wipe, 120000); }); document.addEventListener("visibilitychange", () => { if (document.hidden) wipe(); });
$("signBack").addEventListener("click", () => { wipe(); if (history.length > 1) history.back(); else location.assign("/"); }); window.addEventListener("pagehide", wipe); window.addEventListener("pageshow", (e) => { wipe(); if (e.persisted) location.reload(); });      // nothing is left in a page the browser keeps in memory
(async () => { restoreUser(); if (!S.token) return say(t("Please sign in on the orders page first.", "يُرجى تسجيل الدخول من صفحة الطلبات أولًا.")); if (!id) return say(t("Open this page from a refund.", "تُفتح هذه الصفحة من عملية استرداد أو هدية.")); try { network = { testnet: "Pi Testnet", mainnet: "Pi Network" }[(await api("config", { open: true })).network]; await look(); draw(); } catch (e) { say(why(e), "bad"); } })();

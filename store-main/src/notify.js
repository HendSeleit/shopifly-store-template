// إشعار داخل Pi لعميل شغّل الإشعارات في هذا المتجر. يُرسل من تطبيق التاجر بمفتاحه الموجود في إعدادات متجره، ولا يصل المفتاح إلى المنصة.
// الكلام عام: لا اسم، ولا سعر، ولا نص رسالة. فشله لا يوقف شيئًا، فالخبر نفسه داخل الموقع
const WORDS = { pass: "تأكد موعدك، ورمز الحضور في رسائلك · Your booking is confirmed. The attendance code is in your messages", short: "قطعة في طلبك غير متوفرة · An item in your order is unavailable", state: "تغيّرت حالة طلبك · Your order was updated", track: "شُحن طلبك · Your order was shipped", answer: "وصلك رد من المتجر · The store answered you", file: "وصلك رد من المتجر · The store answered you", helped: "رد المتجر على مشكلتك · The store answered your problem", ideaed: "رد المتجر على رسالتك · The store answered your note", redeem: "استُعملت بطاقة هديتك · Your gift card was used" };
export async function ring(env, uid, name, act) {
  try {
    const key = String(env.PI_API_KEY || "").trim(); if (!key || !WORDS[act]) return false;
    const r = await fetch("https://api.minepi.com/v2/in_app_notifications/notify", { method: "POST", headers: { Authorization: "Key " + key, "Content-Type": "application/json" }, body: JSON.stringify({ notifications: [{ title: String(name || "المتجر").slice(0, 60), body: WORDS[act], user_uid: uid, subroute: "/" }] }), redirect: "manual", signal: AbortSignal.timeout(6000) });
    return r.ok;
  } catch (e) { console.error("notify", String(e?.message || e).slice(0, 100)); return false; }
}

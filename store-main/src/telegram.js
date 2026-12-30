// تنبيهات Telegram لصاحب المتجر، من البوت الخاص به هو. مفتاح البوت في إعدادات متجره في كلاودفلير وحدها (TELEGRAM_BOT_TOKEN)، ولا يصل إلى المنصة ولا إلى أي صفحة.
// التنبيه جملة عامة ورقم طلب: لا اسم عميل، ولا كلام رسالة، ولا عنوان. ولا يستقبل من Telegram أي أمر
const TOKEN = /^\d{6,14}:[\w-]{30,60}$/, api = async (token, method, body) => { const r = await fetch(`https://api.telegram.org/bot${token}/${method}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}), redirect: "manual", signal: AbortSignal.timeout(10000) }), x = await r.json().catch(() => null); return x?.ok ? x.result : null; };
export const tokenOf = (env) => { const t = String(env.TELEGRAM_BOT_TOKEN || "").trim(); return TOKEN.test(t) ? t : ""; };
// s: تخزين متجر التاجر. act: status أو start أو done أو off أو test
export async function telegram(s, env, act) {
  const token = tokenOf(env), tg = (await s.get("tg")) || {}; if (act === "off") { await s.delete("tg"); return { ok: true, key: !!token, on: false }; } if (!token) return { ok: true, key: false, on: false };
  try {
    if (act === "start") { const me = await api(token, "getMe"); if (!me?.username) return { ok: false, error: "tg_key" }; const code = String(100000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 900000)); await s.put("tg", { ...tg, bot: me.username, code, at: Date.now() }); return { ok: true, key: true, on: !!tg.chat, bot: me.username, code }; }
    if (act === "done") { // الرمز صالح 30 دقيقة، ومن محادثة خاصة فقط. من أرسله هو من تصله التنبيهات
      if (!tg.code || Date.now() - tg.at > 1800000) return { ok: false, error: "tg_old" }; const l = (await api(token, "getUpdates", { limit: 100, allowed_updates: ["message"] })) || [], m = l.map((u) => u.message).filter((q) => q?.chat?.type === "private" && String(q.text || "").replace(/^\/start\s*/, "").trim() === tg.code).pop(); if (!m) return { ok: false, error: "tg_wait" };
      await s.put("tg", { bot: tg.bot, chat: m.chat.id }); await api(token, "sendMessage", { chat_id: m.chat.id, text: "تم الربط. ستصلك هنا تنبيهات متجرك." }); return { ok: true, key: true, on: true, bot: tg.bot }; }
    if (act === "test") return tg.chat && (await api(token, "sendMessage", { chat_id: tg.chat, text: "رسالة تجربة من متجرك. التنبيهات تعمل." })) ? { ok: true, key: true, on: true, bot: tg.bot } : { ok: false, error: "tg_fail" };
  } catch { return { ok: false, error: "tg_fail" }; }
  return { ok: true, key: true, on: !!tg.chat, bot: tg.bot || "" };
}
// تنبيه من نوع واحد لا يتكرر خلال gap، فلا تصل عشر رسائل لمحادثة واحدة. فشله لا يوقف شيئًا
export async function alertOwner(s, env, kind, text, gap = 0) {
  try { const token = tokenOf(env), tg = await s.get("tg"); if (!token || !tg?.chat) return; if (gap) { const k = "tg:" + kind, was = (await s.get(k)) || 0; if (Date.now() - was < gap) return; await s.put(k, Date.now()); } await api(token, "sendMessage", { chat_id: tg.chat, text }); } catch (e) { console.error("telegram", String(e?.name || "error")); }
}

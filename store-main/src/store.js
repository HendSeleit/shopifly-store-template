// متجر التاجر: الموقع ولوحته والدفع والفواتير والاسترداد والهدايا، من عنوان واحد في حساب التاجر.
// شكل الصفحات من المنصة. الدفع كله هنا، بتطبيق Pi الخاص بالتاجر، ومن محفظته وإليها.
import { LICENSE, ask, file, page, parts, setup, sha, sign, view } from "./link.js";
import { alertOwner, telegram } from "./telegram.js";
import { ring } from "./notify.js";
const json = (x, status = 200) => new Response(JSON.stringify(x), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
const PLAIN = { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'", "X-Content-Type-Options": "nosniff", "X-Robots-Tag": "noindex, nofollow", "Referrer-Policy": "no-referrer" };
const MESSAGES = {
  no_license: "لم نجد كود ترخيص صحيحًا في إعدادات المتجر. تأكد أن كل قيمة في خانتها.", license_unknown: "كود الترخيص غير معروف للمنصة.", license_other_address: "كود الترخيص مستخدم في متجر آخر. كل متجر له كود خاص به.",
  license_stopped: "ترخيص هذا المتجر متوقف.", name_not_allowed: "اسم المتجر غير مسموح. اختر اسمًا لا يبدأ بحرفي pi.", waiting: "المتجر يتجهز. ستتحدث الصفحة وحدها بعد قليل."
};
export function message(code) {
  const wait = !MESSAGES[code] || code === "waiting";
  return new Response(`<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${wait ? '<meta http-equiv="refresh" content="6">' : ""}<title>المتجر</title><body style="font:500 18px/1.9 Tahoma,Arial,sans-serif;max-width:560px;margin:12vh auto;padding:0 20px;text-align:center"><p>${MESSAGES[code] || MESSAGES.waiting}</p></body></html>`, { status: wait ? 503 : 403, headers: PLAIN });
}
const LEGAL = { "/validation-key.txt": "validation", "/privacy": "privacy", "/terms": "terms" }, VIEWS = { "/": "site", "/desk": "desk", "/pay-desk": "pay-desk" }, API = { "/api/shop": "shop", "/api/room": "room", "/api/banners": "banners", "/api/prices": "prices" };
const box = (env, path, body) => env.STORE_DATA.get(env.STORE_DATA.idFromName("store")).fetch("https://store/" + path, { method: "POST", body: JSON.stringify(body || {}) }).then((r) => r.json());

// أدوات الذكاء وقص الخلفية: من حساب التاجر نفسه في كلاودفلير، بالحصة المجانية التي يعطيها كلاودفلير لكل حساب، وبلا أي مفتاح.
// COST: تقدير تقريبي لما يستهلكه الطلب من 10,000 وحدة في اليوم. النسختان في حساب واحد، فلكل نسخة أقل من النصف، فلا تُحسب على التاجر مبالغ. نموذج غير مكتوب هنا لا يعمل
export const COST = { "@cf/zai-org/glm-4.7-flash": 80, "@cf/openai/whisper-large-v3-turbo": 60, "@cf/meta/m2m100-1.2b": 15, "@cf/black-forest-labs/flux-2-klein-4b": 200 }, SHARE = 4500, CUTS = 1000;
const b64of = (buf) => { const u = new Uint8Array(buf); let s = ""; for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode(...u.subarray(i, i + 32768)); return btoa(s); }, bytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)), late = (p, ms) => { let t; return Promise.race([p, new Promise((_, no) => { t = setTimeout(() => no(new Error("slow")), ms); })]).finally(() => clearTimeout(t)); };
async function runHere(env, asks, b64) { // يعيد { ran } أو { image } أو { error }
  if (!Array.isArray(asks) || asks.length > 4) return { error: "ai_fail" }; const ran = {};
  for (const q of asks) {
    if (q.model === "telegram") return { reply: await box(env, "tg", { act: String(q.input?.do || "") }) };
    const cut = q.model === "cut", cost = cut ? 1 : COST[q.model]; if (!cost || (cut ? !env.IMAGES : !env.AI)) return { error: cut ? "cut_here" : "ai_off" }; const room = await box(env, "room", { k: cut ? "cut" : "ai", n: cost, max: cut ? CUTS : SHARE }); if (!room.ok) return { error: cut ? "cut_month" : "ai_day" };
    try {
      if (cut) { const r = await late(env.IMAGES.input(new Blob([bytes(b64)]).stream()).transform({ segment: "foreground" }).output({ format: "image/webp" }), 40000); return { image: b64of(await (await r.response()).arrayBuffer()) }; }
      if (q.input.form) { const f = new FormData(); for (const [k, v] of Object.entries(q.input.form)) f.append(k, String(v)); f.append("input_image_0", new Blob([bytes(b64)], { type: "image/jpeg" })); const form = new Response(f), r = await late(env.AI.run(q.model, { multipart: { body: form.body, contentType: form.headers.get("content-type") } }), 60000); return r?.image ? { image: r.image } : { error: "failed" }; }
      const r = await late(env.AI.run(q.model, Object.fromEntries(Object.entries(q.input).map(([k, v]) => [k, v === "$b64" ? b64 : v]))), 40000); ran[q.k] = { response: r?.response, choices: r?.choices, text: r?.text, translated_text: r?.translated_text };
    } catch (e) { const s = String(e?.message || e); console.error("tool", q.model, s.slice(0, 160)); if (s !== "slow") await box(env, "room", { k: cut ? "cut" : "ai", n: -cost, max: 1e9 }); return { error: /3036|9422|daily free|allocation/i.test(s) ? (cut ? "cut_month" : "ai_day") : cut ? "cut_fail" : "ai_fail" }; }
  }
  return { ran };
}

// kit: حزمة الدفع { checkoutFetch, getUser }. تُمرَّر من index.js، فيُختبر هذا الملف وحده
export function store(kit) {
  let conf = null, seen = new Set();
  // دقيقة واحدة: قرار الإدارة بإيقاف الدفع أو النسخة يصل خلالها. ولو لم ترد المنصة يبقى آخر إعداد ساعة، والدفع في هذه المدة مغلق
  async function settings(env, origin) {
    if (conf && conf.origin === origin && Date.now() - conf.at < 60000) return conf; const state = await box(env, "state"), id = parts(env.STORE_LICENSE_KEY);
    try { const r = await setup(env, origin, state), x = await r.json().catch(() => null); if (r.status === 200 && x?.ok) { conf = { ...x, origin, at: Date.now() }; await box(env, "keep", { conf }); } else if (r.status < 500 && x?.error) return { error: x.error, id }; else throw new Error("platform " + r.status); }
    catch (e) { const old = conf?.origin === origin ? conf : state.conf; if (!old || old.origin !== origin || Date.now() - old.at > 3600000) return { error: "waiting" }; return { ...old, pay: false, refunds: false }; }
    return conf;
  }
  // ما تقرؤه حزمة الدفع من الإعدادات. المفتاح السري وحده من إعدادات التاجر
  const forKit = (c) => ({ NETWORK: c.net, PAYMENTS_OPEN: String(!!c.pay), REFUNDS_OPEN: String(!!c.refunds), PLACES: "off", PI_SANDBOX: "false", PI_CLIENT_ID: c.clientId || "", PI_VALIDATION_KEY: c.validation || "", ADMIN_PI_USERNAME: c.owner || "", PI_APP_PINET_URL: c.pinet || "", TEST_PRICE_USD: c.testPrice || "" });
  async function who(request, env) { // الشخص كما يقوله خادم Pi، لا كما يقوله المتصفح
    if (!request.headers.get("authorization")) return null; const u = await kit.getUser(request), id = await sha(`shop|${parts(env.STORE_LICENSE_KEY).id}|${u.uid}`);
    if (u.username && !seen.has(id)) { await box(env, "person", { id: await sha(`shop|${parts(env.STORE_LICENSE_KEY).id}|${id}`), uid: u.uid, name: u.username }); /* برقمه كما تعرفه لوحة الموقع: تحتاج إليه الهدية */ if (seen.size > 2000) seen = new Set(); seen.add(id); } return u.username ? { id, name: u.username } : null;
  }
  let ownerName = ""; const isOwner = async (env, me) => { ownerName = conf?.owner || ownerName || (await box(env, "owner")).name; return !!ownerName && me.name.toLowerCase() === ownerName.toLowerCase(); }, good = new Map();
  async function fresh(request, env) { const h = await sha("in|" + request.headers.get("authorization")); if ((good.get(h) || 0) > Date.now()) return true; const r = await box(env, "in", { h }); if (r.ok) { if (good.size > 200) good.clear(); good.set(h, Date.now() + 30000); } return r.ok; }
  async function api(request, env, url) {
    const path = API[url.pathname]; if (path === "prices") return file(url); if (request.method === "POST" && request.headers.get("Origin") !== url.origin) return json({ ok: false, error: "bad_origin" }, 403);
    let me = null; if (path !== "banners") try { me = await who(request, env); } catch (e) { return json({ ok: false, error: e?.status === 503 ? "busy" : "login_required" }, e?.status === 503 ? 503 : 401); }
    const body = request.method === "POST" ? await request.text() : ""; if (body.length > 1400000) return json({ ok: false, error: "bad_input" }, 413);
    let act = "", b64 = ""; try { const j = body ? JSON.parse(body) : {}; act = j.act || ""; b64 = String(j.b64 || ""); if (j.ran !== undefined) return json({ ok: false, error: "bad_input" }, 400); } catch { return json({ ok: false, error: "bad_input" }, 400); }
    // خروج صاحب المتجر من كل أجهزته: كل دخول أقدم من هذه اللحظة لا يفتح لوحته ولا فواتيره. رمز الدخول نفسه لا يُحفظ، بل بصمته
    if (act === "outall") { if (!me || !(await isOwner(env, me))) return json({ ok: false, error: "not_owner" }, 403); good.clear(); return json(await box(env, "outall")); }
    if (me && (await isOwner(env, me)) && !(await fresh(request, env))) return json({ ok: false, error: "login_required" }, 401);
    const up = /^https:\/\/[a-z0-9]+\.pinet\.com$/i.exec(request.headers.get("X-Up") || "")?.[0] || "", r = await ask(env, "shop", { path, q: url.search, who: me, body, up }), text = await r.text();
    if (path !== "shop" || r.status !== 200 || !me) return new Response(text, { status: r.status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
    let x = JSON.parse(text); if (x.error === "run_ai") { const r = await runHere(env, x.asks, b64); if (r.reply) return json(r.reply, r.reply.ok ? 200 : 409); if (!r.ran) return json(r.error ? { ok: false, error: r.error } : { ok: true, image: r.image }, r.error ? 409 : 200); const again = await ask(env, "shop", { path, q: url.search, who: me, body: JSON.stringify({ ...JSON.parse(body), ran: r.ran }), up }); x = await again.json(); if (x.error === "run_ai") x = { ok: false, error: "ai_fail" }; if (!x.ok) return json(x, 409); }
    if (x.ok && ["chat", "voice", "file", "idea", "help", "ask", "book", "offer"].includes(act) && !(["file"].includes(act) && x.to)) await box(env, "tell", { act }); // تنبيه عاجل لصاحب المتجر، إن ربط حسابه
    if (x.bell && x.to) { const { person } = await box(env, "who", { id: x.to }); if (person?.uid) await ring(env, person.uid, conf?.name || "", act); } // إشعار Pi من تطبيق التاجر، لمن شغّل الإشعارات
    if (x.step) { await kit.follow?.(...x.step).catch((e) => console.error("follow:", String(e?.message || e).slice(0, 120))); delete x.step; } // حالة الطلب نفسها في صفحة الفواتير، فيفتح الاسترداد في وقته
    if (act === "wipe-who" && x.ok) { await box(env, "unship", { t: x.tickets || [] }); delete x.tickets; }
    if (act === "forget") await kit.checkoutFetch(new Request(url.origin + "/api/pi/details", { method: "DELETE", headers: { Authorization: request.headers.get("authorization") } }), { ...env, ...forKit(conf || {}) }).catch(() => {}); // بيانات التوصيل المحفوظة عند التاجر أيضًا
    if (act === "desk" && Array.isArray(x.orders) && x.orders.length) { const { ships } = await box(env, "ships", { t: x.orders.map((o) => o.ticket).filter(Boolean) }); for (const o of x.orders) if (ships[o.ticket]) o.ship = ships[o.ticket]; } // العناوين محفوظة هنا، ولا تصل إلى المنصة
    return json(x);
  }
  return async function handle(request, env) {
    const url = new URL(request.url), license = String(env.STORE_LICENSE_KEY || "").trim(), me = parts(license); // قيمة بشكل آخر لا تُرسل ولا تُعرض، فقد تكون مفتاحًا في الخانة الخطأ
    if (url.pathname === "/_shopifly/prove" && request.method === "POST") { const { challenge } = await request.json(); if (!me || !/^[a-f0-9]{32}$/.test(challenge)) return json({ ok: false }, 400); return json({ proof: await sign(license, ["prove", me.id, url.origin, challenge].join("\n")) }); }
    const kitPath = url.pathname.startsWith("/api/pi/"), read = request.method === "GET" || request.method === "HEAD";
    if (!me) return url.pathname === "/" ? message("no_license") : new Response("Not found", { status: 404 });
    if (LEGAL[url.pathname] && read) { const r = await page(me.id, LEGAL[url.pathname], url.origin); return r.status === 200 ? new Response(await r.text(), { headers: url.pathname.endsWith(".txt") ? { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } : PLAIN }) : new Response("Not found", { status: r.status === 404 ? 404 : 503 }); }
    if (/^\/(css|js|img|pic)\/[\w./-]+$/.test(url.pathname) && !url.pathname.includes("..") && read) { const r = await file(url), h = new Headers({ "X-Content-Type-Options": "nosniff" }); for (const k of ["Content-Type", "Cache-Control", "ETag", "Content-Security-Policy"]) if (r.headers.get(k)) h.set(k, r.headers.get(k)); return new Response(r.body, { status: r.status, headers: h }); }
    if (url.pathname === "/site") return new Response(null, { status: 302, headers: { Location: "/" + url.search, "Cache-Control": "no-store" } });
    if (API[url.pathname]) return api(request, env, url);
    if (!kitPath && !(VIEWS[url.pathname] && read)) return new Response("Not found", { status: 404 });
    const c = await settings(env, url.origin); if (c.error) return kitPath ? json({ error: "The store is not ready yet. Please try again." }, 503) : message(c.error);
    if (kitPath) { const conf = forKit(c); for (const k in conf) process.env[k] = conf[k]; if (url.pathname.startsWith("/api/pi/owner/")) { const me = await who(request, env).catch(() => null); if (me && (await isOwner(env, me)) && !(await fresh(request, env))) return json({ error: "Please sign in with Pi first." }, 401); } return kit.checkoutFetch(request, { ...env, ...conf }); }
    if (!c.ready) { const r = await setup(env, url.origin, await box(env, "state"), "open"); return r.status === 200 ? new Response(await r.text(), { headers: PLAIN }) : message((await r.json().catch(() => ({}))).error); } // لم يُختر قالب بعد: صفحة «المتجر متصل»
    const r = await view(me.id, VIEWS[url.pathname], url.origin); if (r.status !== 200) return message("waiting"); return new Response(await r.text(), { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" } });
  };
}

// مكان بيانات المتجر، داخل حساب التاجر: الإعداد الأخير، وعناوين التوصيل، وأرقام العملاء عند Pi، وما ينتظر الوصول إلى المنصة
export function storeData(piStatus) {
  return class StoreData {
    constructor(state, env) { this.s = state.storage; this.env = env; }
    async fetch(request) {
      const s = this.s, path = new URL(request.url).pathname.slice(1), d = request.method === "POST" ? await request.json().catch(() => ({})) : {}, reply = (x) => new Response(JSON.stringify(x));
      switch (path) {
        case "state": { if (!(await s.get("since"))) await s.put("since", Date.now()); let check = await s.get("pi"); if (!check || check.value === "missing" || Date.now() - check.at > 600000) { check = { value: await piStatus(this.env), at: Date.now() }; await s.put("pi", check); } return reply({ data: "ready", pi: check.value, conf: (await s.get("conf")) || null }); }
        case "keep": await s.put("conf", d.conf); return reply({ ok: true });
        case "person": { const k = "p:" + d.id, old = await s.get(k); if (!old || old.name !== d.name) await s.put(k, { uid: d.uid, name: d.name }); return reply({ ok: true }); }
        case "tg": return reply(await telegram(s, this.env, d.act));
        case "tell": { if (!(await s.get("conf"))?.tg) return reply({ ok: true }); const T = { file: "ملف جديد من عميل.", idea: "اقتراح أو شكوى من عميل.", chat: "رسالة جديدة من عميل.", voice: "رسالة صوتية جديدة من عميل.", help: "عميل أبلغ عن مشكلة في طلبه.", ask: "طلب مكتوب جديد.", book: "موعد جديد.", offer: "عميل عرض منتجًا للبيع." }; if (T[d.act]) await alertOwner(s, this.env, d.act, T[d.act] + " التفاصيل في لوحة متجرك.", ["chat", "voice", "file"].includes(d.act) ? 600000 : 0); return reply({ ok: true }); }
        case "room": { const k = "room:" + d.k + ":" + new Date().toISOString().slice(0, d.k === "cut" ? 7 : 10), n = (await s.get(k)) || 0; if (n + d.n > d.max) return reply({ ok: false }); if (!n) { const old = await s.get("room:last:" + d.k); if (old && old !== k) await s.delete(old); await s.put("room:last:" + d.k, k); } await s.put(k, Math.max(0, n + d.n)); return reply({ ok: true }); } // ما استُهلك اليوم من حصة الذكاء، وهذا الشهر من القص
        case "who": return reply({ person: (await s.get("p:" + d.id)) || null });
        case "in": { const l = (await s.get("ins")) || {}, out = (await s.get("out")) || 0, at = l[d.h]; if (at) return reply({ ok: at > out }); const now = Date.now(), k = Object.keys(l); if (k.length >= 300) for (const x of k.sort((a, b) => l[a] - l[b]).slice(0, 100)) delete l[x]; l[d.h] = now; await s.put("ins", l); return reply({ ok: true }); }
        case "owner": return reply({ name: (await s.get("conf"))?.owner || "" });
        case "outall": await s.put("out", Date.now()); return reply({ ok: true });
        case "unship": for (const t of (d.t || []).slice(0, 1500)) if (/^[a-f0-9]{24}$/.test(t)) await s.delete("ship:" + t); return reply({ ok: true });
        case "ships": { const ships = {}; for (const t of (d.t || []).slice(0, 1500)) { const x = /^[a-f0-9]{24}$/.test(t) && (await s.get("ship:" + t)); if (x) ships[t] = x; } return reply({ ships }); }
        // حدث مال: يُحفظ أولًا ثم يُرسل. لو انقطع الاتصال تُعاد المحاولة وحدها، فلا يبقى طلب مدفوع مكتوبًا «بانتظار الدفع»
        case "event": { if (d.ship && d.event.ticket) await s.put("ship:" + d.event.ticket, d.ship); const l = (await s.get("later")) || []; l.push({ ...d.event, k: crypto.randomUUID() }); await s.put("later", l.slice(-500)); await this.send(); if (d.event.what === "paid" && (await s.get("conf"))?.tg) await alertOwner(s, this.env, "paid", `وصلت دفعة جديدة. رقم الطلب: ${String(d.event.order || "").slice(0, 24)}`); return reply({ ok: true }); }
      }
      return reply({ ok: false });
    }
    async send() {
      const s = this.s; for (const x of ((await s.get("later")) || []).slice(0, 25)) {
        let done = false; try { const r = await ask(this.env, "sale", x); done = r.status === 200 || r.status === 410; if (r.status === 200) { const k = await r.json().catch(() => null), p = k?.bell && (await s.get("p:" + k.to)); if (p?.uid) await ring(this.env, p.uid, (await s.get("conf"))?.name || "", "pass"); } } catch { /* تُعاد المحاولة */ }
        if (!done) { const n = ((await s.get("tries")) || 0) + 1; await s.put("tries", n); await s.setAlarm(Date.now() + Math.min(3600000, 15000 * 2 ** Math.min(n, 8))); return; } await s.put("later", ((await s.get("later")) || []).filter((q) => q.k !== x.k)); await s.put("tries", 0);
      }
      if (((await s.get("later")) || []).length) await s.setAlarm(Date.now() + 1000);
    }
    async alarm() { await this.send(); }
  };
}
export { LICENSE };

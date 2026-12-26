// متجر التاجر: يعمل في حسابه، ويحفظ بياناته، ويعرض صفحات المنصة بعد أن يثبت ترخيصه.
// الترخيص نفسه لا يخرج من هنا: يُرسل توقيع محسوب منه فقط.
import { PLATFORM } from "./platform.js";
import { piStatus } from "./pi.js";

const LICENSE = /^sl_(testnet|mainnet)_([a-z0-9]{12})_[a-f0-9]{48}$/;
const HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex, nofollow",
  "Referrer-Policy": "no-referrer"
};
const MESSAGES = {
  no_license: "لم نجد كود ترخيص صحيحًا في إعدادات المتجر. تأكد أن كل قيمة في خانتها.",
  license_unknown: "كود الترخيص غير معروف للمنصة.",
  license_other_address: "كود الترخيص مستخدم في متجر آخر. كل متجر له كود خاص به.",
  license_stopped: "ترخيص هذا المتجر متوقف.",
  name_not_allowed: "اسم المتجر غير مسموح. اختر اسمًا لا يبدأ بحرفي pi.",
  waiting: "المتجر يتجهز. ستتحدث الصفحة وحدها بعد قليل."
};

const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
async function sign(license, text) {
  const raw = await crypto.subtle.digest("SHA-256", enc.encode("shopifly-license|" + license));
  const key = await crypto.subtle.importKey("raw", enc.encode(hex(raw)), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, enc.encode(text)));
}

function message(code) {
  const wait = !MESSAGES[code] || code === "waiting";
  const html = `<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${wait ? '<meta http-equiv="refresh" content="6">' : ""}<title>المتجر</title><body style="font:500 18px/1.9 Tahoma,Arial,sans-serif;max-width:560px;margin:12vh auto;padding:0 20px;text-align:center"><p>${MESSAGES[code] || MESSAGES.waiting}</p></body></html>`;
  return new Response(html, { status: wait ? 503 : 403, headers: HEADERS });
}

async function openStore(env, origin, license) {
  const id = license.match(LICENSE)[2];
  const { data, pi } = await (await env.STORE_DATA.get(env.STORE_DATA.idFromName("store")).fetch("https://store/state")).json();
  const ts = Date.now(), nonce = hex(crypto.getRandomValues(new Uint8Array(16)));
  const sig = await sign(license, ["open", id, origin, ts, nonce, data, pi].join("\n"));
  const res = await fetch(PLATFORM + "/api/connect/open", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, origin, ts, nonce, data, pi, sig }),
    redirect: "manual",
    signal: AbortSignal.timeout(20000)
  });
  if (res.status === 200) return new Response(await res.text(), { headers: HEADERS });
  const reply = await res.json().catch(() => ({}));
  return message(reply.error);
}

// الصفحات التي تطلبها باي: كود التحقق، والخصوصية، والشروط. محتواها عام، فلا يُرسل معها توقيع ولا سر
const PAGES = { "/validation-key.txt": "validation", "/privacy": "privacy", "/terms": "terms" };
async function openPage(url, id) {
  const res = await fetch(`${PLATFORM}/api/connect/page?${new URLSearchParams({ id, p: PAGES[url.pathname], origin: url.origin })}`, { redirect: "manual", signal: AbortSignal.timeout(15000) });
  if (res.status !== 200) return new Response("Not found", { status: res.status === 404 ? 404 : 503 });
  return new Response(await res.text(), { headers: url.pathname.endsWith(".txt") ? { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } : HEADERS });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const license = String(env.STORE_LICENSE_KEY || "").trim();
    const valid = LICENSE.test(license); // قيمة بشكل آخر لا تُرسل ولا تُعرض، فقد تكون مفتاحًا في الخانة الخطأ
    try {
      // المنصة تسأل: هل هذا العنوان يحمل الترخيص فعلًا؟ الرد توقيع صالح لهذا السؤال وحده
      if (url.pathname === "/_shopifly/prove" && request.method === "POST") {
        const { challenge } = await request.json();
        if (!valid || !/^[a-f0-9]{32}$/.test(challenge)) return Response.json({ ok: false }, { status: 400 });
        return Response.json({ proof: await sign(license, ["prove", license.match(LICENSE)[2], url.origin, challenge].join("\n")) });
      }
      if (PAGES[url.pathname] && valid && request.method === "GET") return await openPage(url, license.match(LICENSE)[2]);
      if (url.pathname !== "/") return new Response("Not found", { status: 404 });
      if (request.method !== "GET") return new Response("Method not allowed", { status: 405 });
      return valid ? await openStore(env, url.origin, license) : message("no_license");
    } catch {
      return message("waiting");
    }
  }
};

// مكان بيانات المتجر، داخل حساب التاجر
export class StoreData {
  constructor(state, env) { this.storage = state.storage; this.env = env; }
  async fetch() {
    if (!(await this.storage.get("since"))) await this.storage.put("since", Date.now());
    let check = await this.storage.get("pi");
    if (!check || check.value === "missing" || Date.now() - check.at > 600000) {
      check = { value: await piStatus(this.env), at: Date.now() };
      await this.storage.put("pi", check);
    }
    return Response.json({ data: (await this.storage.get("since")) ? "ready" : "missing", pi: check.value });
  }
}

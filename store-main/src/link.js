// كلام المتجر مع المنصة. الترخيص لا يخرج من هنا: يُرسل توقيع محسوب منه فقط. ومفتاح باي لا يُرسل أبدًا.
import { PLATFORM } from "./platform.js";
export const LICENSE = /^sl_(testnet|mainnet)_([a-z0-9]{12})_[a-f0-9]{48}$/;
const enc = new TextEncoder(), hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
export const random = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));
export const sha = async (s) => hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));
export async function sign(license, text) {
  const key = await crypto.subtle.importKey("raw", enc.encode(await sha("shopifly-license|" + license)), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, enc.encode(text)));
}
export const parts = (license) => { const m = LICENSE.exec(String(license || "").trim()); return m && { net: m[1], id: m[2] }; };
const post = (path, body) => fetch(PLATFORM + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), redirect: "manual", signal: AbortSignal.timeout(20000) });

// طلب موقّع: ما يُوقَّع هو النص المرسل نفسه، فلا يتغير حرف في الطريق
export async function ask(env, path, data) {
  const license = String(env.STORE_LICENSE_KEY).trim(), { id } = parts(license), text = JSON.stringify(data), ts = Date.now();
  return post("/api/connect/" + path, { id, ts, text, sig: await sign(license, [path, id, ts, text].join("\n")) });
}
// إعدادات المتجر من المنصة. أول طلب يثبّت عنوان المتجر، كما في صفحة الاتصال
export async function setup(env, origin, state, word = "setup") {
  const license = String(env.STORE_LICENSE_KEY).trim(), { id } = parts(license), ts = Date.now(), nonce = random(16), { data, pi } = state;
  return post("/api/connect/" + word, { id, origin, ts, nonce, data, pi, sig: await sign(license, [word, id, origin, ts, nonce, data, pi].join("\n")) });
}
export const page = (id, p, origin) => fetch(`${PLATFORM}/api/connect/page?${new URLSearchParams({ id, p, origin })}`, { redirect: "manual", signal: AbortSignal.timeout(15000) });
export const view = (id, p, origin) => fetch(`${PLATFORM}/api/connect/view?${new URLSearchParams({ id, p, origin })}`, { redirect: "manual", signal: AbortSignal.timeout(15000) });
export const file = (url) => fetch(PLATFORM + url.pathname + url.search, { redirect: "manual", signal: AbortSignal.timeout(20000) });

// خريطة العنوان والموقع في المتجر المنشور، من Azure Maps بمفتاح التاجر وحده (AZURE_MAPS_KEY في إعدادات متجره). الصفحة تسأل المتجر، والمتجر يسأل الخدمة، فلا يصل المفتاح إلى المتصفح ولا إلى المنصة.
// بلا مفتاح تبقى الخريطة مغلقة ويُكتب العنوان باليد. لا يُحفظ شيء من الخريطة في المتجر. الحدود اليومية نصف المجاني في الشهر، لأن النسختين قد تكونان في حساب واحد.
const HOST = "https://atlas.microsoft.com", V = "2026-01-01", TILES = 1100, ASKS = 80, MINE = { tile: 150, ask: 12 }, LANG = { ar: "ar", en: "en-US" };
export const mapsKey = (env) => { const k = String(env.AZURE_MAPS_KEY || "").trim(); return /^[\w-]{30,120}$/.test(k) ? k : ""; };
const each = new Map(); // حد الشخص الواحد في اليوم
const mayI = (me, k) => { const at = `${new Date().toISOString().slice(0, 10)}|${me}|${k}`; if (each.size > 5000) each.clear(); const n = (each.get(at) || 0) + 1; each.set(at, n); return n <= MINE[k]; };
async function get(env, path, q, lang) { const r = await fetch(HOST + path + "?" + new URLSearchParams({ "api-version": V, ...q }), { headers: { "subscription-key": mapsKey(env), "Accept-Language": LANG[lang] }, signal: AbortSignal.timeout(8000) }); if (!r.ok) { await r.body?.cancel(); throw new Error("maps " + r.status); } return r; }
const s = (v, n) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, n) : "");
// room: (نوع، حد) => هل بقي مكان اليوم. back: يعيد ما لم يُستهلك
export async function maps(request, env, url, me, room) {
  const json = (x, status = 200) => Response.json(x, { status, headers: { "Cache-Control": "no-store" } }), no = (e, st = 503) => json({ ok: false, error: e }, st), lang = url.searchParams.get("l") === "en" ? "en" : "ar"; if (!mapsKey(env)) return no("map_off");
  const run = async (k, max, f) => { if (!mayI(me, k)) return no("map_day", 429); if (!(await room("map-" + k, 1, max)).ok) return no("map_day", 429); try { return await f(); } catch (e) { await room("map-" + k, -1, 1e9); console.error("map", String(e?.message || e).slice(0, 80)); return no("map_off"); } };
  if (request.method === "GET") {
    const [z, x, y] = ["z", "x", "y"].map((k) => (/^\d{1,7}$/.test(url.searchParams.get(k) || "") ? Number(url.searchParams.get(k)) : NaN)); if (!(z >= 3 && z <= 18) || !(x < 2 ** z) || !(y < 2 ** z)) return no("bad_input", 400);
    return run("tile", TILES, async () => { const r = await get(env, "/map/tile", { tilesetId: "microsoft.base.road", zoom: z, x, y, tileSize: 512, language: LANG[lang] }, lang); if (!/^image\//.test(r.headers.get("content-type") || "")) throw new Error("no picture"); return new Response(await r.arrayBuffer(), { headers: { "Content-Type": "image/png", "X-Content-Type-Options": "nosniff", "Cache-Control": "private, max-age=86400" } }); });
  }
  const b = await request.json().catch(() => ({}));
  if (b.act === "find") { const q = s(b.q, 160), c = /^[A-Z]{2}$/.test(b.country || "") ? b.country : ""; if (q.length < 2) return no("miss", 400); return run("ask", ASKS, async () => { const f = (await (await get(env, "/geocode", { query: q, top: 1, ...(c ? { countryRegion: c } : {}) }, lang)).json()).features?.[0]?.geometry?.coordinates; return json({ ok: true, at: Number.isFinite(f?.[0]) && Number.isFinite(f?.[1]) ? [f[1], f[0]] : null }); }); }
  if (b.act === "where") { const [y, x] = [Number(b.at?.[0]), Number(b.at?.[1])]; if (!(Math.abs(y) <= 85) || !(Math.abs(x) <= 180)) return no("bad_input", 400); return run("ask", ASKS, async () => { const a = (await (await get(env, "/reverseGeocode", { coordinates: `${x.toFixed(6)},${y.toFixed(6)}` }, lang)).json()).features?.[0]?.properties?.address; return json({ ok: true, text: s(a?.formattedAddress, 240) }); }); }
  return no("bad_input", 400);
}

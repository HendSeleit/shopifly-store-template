// أرقام حساب التاجر في كلاودفلير مقابل حدود الخطة المجانية، لصاحب المتجر وحده. المفتاح CF_USAGE_TOKEN (قراءة فقط: Account Analytics: Read) ورقم الحساب CF_ACCOUNT يكتبهما التاجر بيده في حسابه، ولا يصلان إلى المنصة.
// الحدود كما في صفحات أسعار كلاودفلير في 2026-12-27، ونفس الأسئلة في src/cloud.js عند المنصة
const MAX = { req: 1e5, doReq: 1e5, rowsW: 1e5, rowsR: 5e6, kvW: 1000, kvR: 1e5, awake: 13000, store: 5e9, kvStore: 1e9 };
const D = (a, b) => `date_geq: "${a}", date_leq: "${b}"`, T = (a, b) => `datetime_geq: "${a}T00:00:00Z", datetime_leq: "${b}T23:59:59Z"`, ASKS = {
  work: (a, b) => [D, T].map((f) => `workersInvocationsAdaptive(limit: 10000, filter: {${f(a, b)}}) { sum { requests } dimensions { date } }`),
  objects: (a, b) => [D, T].map((f) => `durableObjectsInvocationsAdaptiveGroups(limit: 10000, filter: {${f(a, b)}}) { sum { requests } dimensions { date } }`),
  rows: (a, b) => [D, T].map((f) => `durableObjectsPeriodicGroups(limit: 10000, filter: {${f(a, b)}}) { sum { rowsRead rowsWritten } dimensions { date } }`),
  awake: (a, b) => ["duration", "activeTime"].map((k) => `durableObjectsPeriodicGroups(limit: 10000, filter: {${D(a, b)}}) { sum { ${k} } dimensions { date } }`),
  size: (a, b) => [D, T].map((f) => `durableObjectsSqlStorageGroups(limit: 10000, filter: {${f(a, b)}}) { max { storedBytes } dimensions { date namespaceId } }`),
  kv: (a, b) => [`kvOperationsAdaptiveGroups(limit: 10000, filter: {${D(a, b)}}) { sum { requests } dimensions { date actionType } }`],
  kvSize: (a, b) => [`kvStorageAdaptiveGroups(limit: 10000, filter: {${D(a, b)}}) { max { byteCount } dimensions { date namespaceId } }`]
};
async function ask(env, forms) {
  for (const f of forms) try {
    const r = await fetch("https://api.cloudflare.com/client/v4/graphql", { method: "POST", headers: { Authorization: "Bearer " + String(env.CF_USAGE_TOKEN).trim(), "Content-Type": "application/json" }, body: JSON.stringify({ query: `{ viewer { accounts(filter: {accountTag: "${String(env.CF_ACCOUNT).trim()}"}) { rows: ${f} } } }` }), redirect: "manual", signal: AbortSignal.timeout(12000) });
    if (r.status === 401 || r.status === 403) return "denied"; const d = await r.json(), rows = d.data?.viewer?.accounts?.[0]?.rows; if (!d.errors?.length && Array.isArray(rows)) return rows; if (/auth|permission|access/i.test(d.errors?.[0]?.message || "")) return "denied";
  } catch (e) { console.error("usage", String(e.message || e).slice(0, 80)); }
  return null;
}
let kept = null; // قراءة واحدة كل دقيقتين، ولو فُتحت اللوحة مرات كثيرة
export async function usage(env, now = Date.now()) {
  if (!env.CF_USAGE_TOKEN || !/^[a-f0-9]{32}$/.test(String(env.CF_ACCOUNT || "").trim())) return { error: "no_key" }; if (kept && now - kept.at < 120000) return kept;
  const day = (t) => new Date(t).toISOString().slice(0, 10), today = day(now), from = day(now - 5 * 86400000), got = Object.fromEntries(await Promise.all(Object.entries(ASKS).map(async ([k, f]) => [k, await ask(env, f(SIZES.includes(k) ? from : today, today))])));
  const all = Object.values(got); if (all.every((x) => x === "denied")) return { error: "denied" }; if (!all.some(Array.isArray)) return { error: "down" };
  const sum = (l, f) => (Array.isArray(l) ? l.filter((r) => r.dimensions.date === today).reduce((n, r) => n + (Number(f(r)) || 0), 0) : null), is = (k) => (r) => (r.dimensions.actionType === k ? r.sum.requests : 0), last = (l, f) => { if (!Array.isArray(l)) return null; const m = {}; for (const r of [...l].sort((a, b) => (a.dimensions.date < b.dimensions.date ? -1 : 1))) m[r.dimensions.namespaceId] = Number(f(r)) || 0; return Object.values(m).reduce((a, b) => a + b, 0); };
  const v = { req: sum(got.work, (r) => r.sum.requests), doReq: sum(got.objects, (r) => r.sum.requests), rowsW: sum(got.rows, (r) => r.sum.rowsWritten), rowsR: sum(got.rows, (r) => r.sum.rowsRead), kvW: sum(got.kv, is("write")), kvR: sum(got.kv, is("read")), awake: sum(got.awake, (r) => (r.sum.duration !== undefined ? r.sum.duration : (r.sum.activeTime / 1e6) * 0.125)), store: last(got.size, (r) => r.max.storedBytes), kvStore: last(got.kvSize, (r) => r.max.byteCount) };
  return (kept = { at: now, items: Object.entries(v).filter(([, n]) => n !== null).map(([k, n]) => ({ k, used: n, max: MAX[k], part: Math.round((n / MAX[k]) * 1000) / 10 })) });
}
const SIZES = ["size", "kvSize"];

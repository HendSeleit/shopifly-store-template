// بداية متجر التاجر. لا تكتب أي مفتاح في هذه الملفات: المفاتيح مكانها إعدادات متجرك في كلاودفلير.
import { checkoutFetch, checkoutScheduled, CheckoutDB, follow } from "../pay-kit/server/index.js";
import { getUser } from "../pay-kit/server/core.js";
import { message, store, storeData } from "./store.js";
import { parts } from "./link.js";
import { piStatus } from "./pi.js";
const handle = store({ checkoutFetch, getUser, follow });
export { CheckoutDB };
export const StoreData = storeData(piStatus);
export default {
  async fetch(request, env) { try { return await handle(request, env); } catch (e) { console.error("store:", String(e?.message || e).slice(0, 200)); return new URL(request.url).pathname.startsWith("/api/") ? Response.json({ ok: false, error: "busy" }, { status: 503 }) : message("waiting"); } },
  // كل ساعة: الدفعات والاستردادات التي لم تُعرف نتيجتها
  async scheduled(event, env) { const me = parts(env.STORE_LICENSE_KEY); if (!me) return; process.env.NETWORK = me.net; await checkoutScheduled(); }
};

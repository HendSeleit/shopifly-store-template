// Shopifly store template — Worker
// يعمل على حسابك في Cloudflare. أي مفتاح سري يوضع هنا كـ Secret
// في Cloudflare فقط، ولا يمر بمنصة Shopifly ولا يُكتب في الكود.

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // فحص الجاهزية: يُرجع نعم/لا فقط، ولا يكشف أي قيمة سرية
    if (url.pathname === "/health") {
      const secretName = env.STORE_TYPE === "pi" ? "PI_API_KEY" : "PAYMENT_API_KEY";
      return Response.json(
        {
          ok: true,
          store: env.STORE_NAME || "",
          type: env.STORE_TYPE || "",
          kv: !!env.KV,
          secret: !!env[secretName],
          secretName
        },
        { headers: { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" } }
      );
    }

    // ملف تحقق الدومين لـ Pi (قيمته غير سرية)
    if (url.pathname === "/validation-key.txt" && env.VALIDATION_KEY) {
      return new Response(env.VALIDATION_KEY, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
    }

    return env.ASSETS.fetch(request);
  }
};

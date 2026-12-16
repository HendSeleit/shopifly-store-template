# Shopifly Store Template

مستودع متجرك. أنشأته منصة Shopifly على حسابك في GitHub.

- `store.config.json` و`wrangler.toml`: إعدادات غير سرية تكتبها المنصة.
- **لا تضع أي مفتاح سري في هذا المستودع.** المفاتيح (مثل `PI_API_KEY`) تُضاف فقط من
  Cloudflare ← Workers & Pages ← مشروعك ← Settings ← Variables and Secrets ← **Secret**.
- `/health` يعرض هل المفتاح موجود (نعم/لا) دون كشف قيمته.

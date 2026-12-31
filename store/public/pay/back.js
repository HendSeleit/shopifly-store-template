// الرجوع من صفحة دخول Pi في المتصفح العادي: حزمة الدفع تتأكد من الشخص، ثم نرجع إلى المكان الذي طلب الدخول.
// من ألغى يرجع إلى مكانه أيضًا. ولوحة الموقع لا تُفتح بلا دخول، فيرجع منها إلى الصفحة الأولى حتى لا يدور
let go = "/", lang = "ar"; try { go = sessionStorage.getItem("sw_go") || "/"; sessionStorage.removeItem("sw_go"); lang = (localStorage.getItem("sf_lang") || "ar") === "ar" ? "ar" : "en"; } catch (e) {}
if (!/^\/(desk|pay-desk)?([?#].*)?$/.test(go)) go = "/";
const el = (id) => document.getElementById(id), pay = /[?&]pay=/.test(location.search), no = /[#&]error=/.test(location.hash), home = /^\/(desk|pay-desk)/.test(go) ? "/" : go; document.documentElement.lang = lang;
el("back").textContent = pay ? "" : lang === "ar" ? "نتحقق من حسابك…" : "Checking your account…"; el("home").textContent = lang === "ar" ? "العودة إلى الموقع" : "Back to the site"; el("home").href = home; if (pay) document.body.classList.add("now");
window.PiCheckoutOptions = { lang, back: "/" };
if (no && !pay) location.replace(home); else import("/pay/pi-checkout.js").then(() => window.PiCheckout.ready()).then(() => { if (!pay) window.PiCheckout.onUser((u) => { if (u) location.replace(go); }); });

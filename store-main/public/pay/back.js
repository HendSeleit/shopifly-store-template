// الرجوع من صفحة دخول Pi في المتصفح العادي: حزمة الدفع تتأكد من الشخص، ثم نرجع إلى المكان الذي طلب الدخول
let go = "/"; try { go = sessionStorage.getItem("sw_go") || "/"; sessionStorage.removeItem("sw_go"); } catch (e) {}
if (!/^\/(desk|pay-desk)?([?#].*)?$/.test(go)) go = "/";
const pay = /[?&]pay=/.test(location.search); if (pay) document.getElementById("back").textContent = "";
import("/pay/pi-checkout.js").then(() => window.PiCheckout.ready()).then(() => { if (!pay) window.PiCheckout.onUser((u) => { if (u) location.replace(go); }); });

/*
  Contact and delivery fields. Lists: server/regions.json (Unicode CLDR). Phone rules: libphonenumber. The SERVER checks everything again (server/address.js).
*/
import { $, S, esc, t } from "./core.js";
import { lookUpAddress, setRegions } from "./places.js";

let REGIONS = null, libphonenumber = null;
/** The position the customer agreed to send with this order, or null. */
export const positionNow = () => addressLocation;
let addressLocation = null;       // { lat, lng, accuracy }: only after the customer pressed the button and agreed

/** The lists and the phone rules, loaded when the first form opens. */
export async function loadAddressData() {
    try { [libphonenumber, { default: REGIONS }] = await Promise.all([import("libphonenumber-js/max"), import("../server/regions.json")]); setRegions(REGIONS); }
    catch (e) { console.error("Address data:", e); throw new Error(t("The address lists could not be loaded. Please check your connection and try again.", "تعذر تحميل قوائم العنوان. تأكد من الاتصال وحاول مرة أخرى.")); }
}

const countryNames = (lang) => { try { return new Intl.DisplayNames([lang], { type: "region" }); } catch (e) { return { of: (c) => c }; } };
function countryOptions(selected, withDial) {
    const names = countryNames(S.lang);
    return `<option value="">${t("Choose…", "اختر…")}</option>` + Object.keys(REGIONS).map((c) => [c, names.of(c) || c]).sort((a, b) => a[1].localeCompare(b[1], S.lang))
        .map(([c, n]) => `<option value="${c}" ${c === selected ? "selected" : ""}>${esc(n)}${withDial ? " +" + libphonenumber.getCountryCallingCode(c) : ""}</option>`).join("");
}
const regionLabel = (r) => S.lang === "ar" && r[2] ? r[2] : r[1];
function regionOptions(country, selected) {
    const list = [...(REGIONS[country] || [])].sort((a, b) => regionLabel(a).localeCompare(regionLabel(b), S.lang));
    return `<option value="">${t("Choose…", "اختر…")}</option>` + list.map((r) => `<option value="${esc(r[0])}" ${r[0] === selected ? "selected" : ""}>${esc(regionLabel(r))}</option>`).join("");
}
/* ---- mobile numbers: the country code is a list, the box takes digits only ---- */
/** How many digits a mobile number has in this country, and whether a first 0 is dropped after the country code. */
function phoneRule(country) {
    try { const m = new libphonenumber.Metadata(); m.selectNumberingPlan(country); const type = m.numberingPlan.type("MOBILE"); return { lengths: (type && type.possibleLengths()) || [], dropZero: m.numberingPlan.nationalPrefix() === "0" }; }
    catch (e) { return { lengths: [], dropZero: false }; }
}
/** 9, 10 or 11, in the words of the chosen language. */
const oneOf = (list) => { try { return new Intl.ListFormat(S.lang === "en" ? "en-GB" : S.lang, { type: "disjunction" }).format(list.map(String)); } catch (e) { return list.join(" / "); } };
function phoneRuleText(country) {
    if (!country) return t("Choose the country code, then type numbers only.", "يُرجى اختيار مفتاح الدولة، ثم كتابة أرقام فقط.");
    const { lengths, dropZero } = phoneRule(country), count = oneOf(lengths), code = libphonenumber.getCountryCallingCode(country);
    if (!count) return dropZero ? t(`Write the whole number after +${code}, without the first 0. Numbers only.`, `يُرجى كتابة الرقم كاملًا بعد \u2066+${code}\u2069، بدون الصفر الأول. أرقام فقط.`) : t(`Write the whole number after +${code}. Numbers only.`, `يُرجى كتابة الرقم كاملًا بعد \u2066+${code}\u2069. أرقام فقط.`);
    return dropZero ? t(`${count} digits after +${code}, without the first 0. Numbers only.`, `عدد الأرقام بعد \u2066+${code}\u2069: ${count}، بدون الصفر الأول. أرقام فقط.`) : t(`${count} digits after +${code}. Numbers only.`, `عدد الأرقام بعد \u2066+${code}\u2069: ${count}. أرقام فقط.`);
}
/** A saved or pasted number split into its country and the digits after the country code. */
function splitPhone(value, country) {
    const n = value ? libphonenumber.parsePhoneNumberFromString(String(value), country || undefined) : null;
    return n && n.isValid() ? { country: n.country || country, digits: n.nationalNumber } : { country, digits: String(value || "").replace(/\D/g, "") };
}
const latinDigits = (s) => s.replace(/[\u0660-\u0669]/g, (d) => d.charCodeAt(0) - 0x660).replace(/[\u06f0-\u06f9]/g, (d) => d.charCodeAt(0) - 0x6f0);
/** An email address has English letters, digits and a few signs only. Anything else is dropped, typed or pasted. */
const cleanEmail = (s) => latinDigits(s).replace(/[^A-Za-z0-9.!#$%&'*+/=?^_`{|}~@-]/g, "");
/** Keeps digits only, whatever was typed, pasted or filled in by the phone. */
function cleanPhone(el, list) {
    const raw = latinDigits(el.value).trim(); let digits = raw.replace(/\D/g, "");
    if (/^(\+|00)/.test(raw)) { const whole = splitPhone("+" + digits.replace(/^00/, "")); if (whole.country && REGIONS[whole.country]) { list.value = whole.country; digits = whole.digits; } }
    if (list.value) {
        const { lengths, dropZero } = phoneRule(list.value); const code = libphonenumber.getCountryCallingCode(list.value); const max = lengths[lengths.length - 1];
        if (digits.startsWith(code) && lengths.includes(digits.length - code.length) && !lengths.includes(digits.length)) digits = digits.slice(code.length);
        if (dropZero) digits = digits.replace(/^0+/, "");
        if (max) digits = digits.slice(0, max);
    }
    if (el.value !== digits) el.value = digits;
}
function phoneField(name, label, value, country, must) {
    const p = splitPhone(value, country);
    return `<div class="pic-field"><label>${label}</label><div class="pic-phone"><select name="${name}Country" aria-label="${t("Country code", "مفتاح الدولة")}" ${must}>${countryOptions(p.country, true)}</select>
        <input name="${name}" type="tel" dir="ltr" value="${esc(p.digits)}" inputmode="numeric" autocomplete="${name === "phone" ? "tel" : "off"}" maxlength="25" ${must}></div>
        <p class="pic-hint" id="pic-rule-${name}">${esc(phoneRuleText(p.country))}</p></div>`;
}
function bindPhone(form, name) {
    const el = form.elements[name], list = form.elements[name + "Country"];
    const rule = () => { $("rule-" + name).textContent = phoneRuleText(list.value); };
    el.addEventListener("beforeinput", (e) => { if (e.inputType === "insertText" && e.data && !/\d/.test(latinDigits(e.data))) e.preventDefault(); });
    el.addEventListener("input", () => { cleanPhone(el, list); rule(); });
    list.addEventListener("change", () => { cleanPhone(el, list); rule(); [list, el].forEach((x) => { if (x.value || x.getAttribute("aria-invalid")) showProblem(form, x); }); });
}

/** The fields. `address` is false when nothing in the cart is delivered; `required` is false in "My details". */
export function contactFields(p, { address = true, required = true, parts = false } = {}) {
    const v = (k) => esc(p[k] || ""); const star = required ? ' <span class="req">*</span>' : ""; const must = required ? "required" : "";
    const guess = REGIONS[S.config.country] ? S.config.country : "";
    const country = (REGIONS[p.countryCode] ? p.countryCode : "") || guess; const dial = p.phoneCountry || country;
    addressLocation = null; const part = (en, ar) => (parts ? `<h3 class="pic-part">${t(en, ar)}</h3>` : "");      // parts: a title above each group of fields
    return `${part("Contact", "بيانات التواصل")}<div class="pic-field"><label>${t("Full name", "الاسم بالكامل")}${star}</label><input name="fullName" value="${v("fullName")}" autocomplete="name" maxlength="80" ${must}></div>
      ${phoneField("phone", t("Mobile number", "رقم الهاتف المحمول") + star, p.phone, dial, must)}
      ${phoneField("phone2", t("Second mobile number (optional)", "رقم هاتف محمول آخر (اختياري)"), p.phone2, p.phone2Country || dial, "")}
      ${S.config.askEmail ? `<div class="pic-field"><label>${t("Email", "البريد الإلكتروني")}${star}</label><input name="email" type="email" dir="ltr" value="${v("email")}" autocomplete="email" maxlength="254" ${must}></div>` : ""}
      ${address ? `${part("Delivery address", "عنوان التوصيل")}<div class="pic-locate"><button type="button" class="pic-btn ghost" id="pic-locateBtn">${t("Use my current location", "استخدم موقعي الحالي")}</button>
        <p class="pic-hint" id="pic-locateMsg">${t("Your phone asks for your permission first. We fill in the address and you check it. Your position goes with this order so the courier can find you.", "سيطلب هاتفك إذنك أولًا. نملأ العنوان وتراجعه أنت. يُرفق موقعك بهذا الطلب حتى يصل إليك المندوب.")}</p></div>
      <div class="pic-row"><div class="pic-field"><label>${t("Country", "الدولة")}${star}</label><select name="countryCode" autocomplete="country" ${must}>${countryOptions(country)}</select></div>
      <div class="pic-field" id="pic-regionField"><label>${t("State / governorate", "الولاية / المحافظة")}${star}</label><select name="regionCode" ${must}>${regionOptions(country, p.regionCode)}</select></div></div>
      <div class="pic-row"><div class="pic-field"><label>${t("City / area", "المدينة / المنطقة")}${star}</label><input name="city" value="${v("city")}" autocomplete="address-level2" maxlength="60" ${must}></div>
      <div class="pic-field"><label>${t("Postal code (if your country uses one)", "الرمز البريدي (إن وُجد في بلدك)")}</label><input name="postal" dir="ltr" value="${v("postal")}" autocomplete="postal-code" maxlength="12"></div></div>
      <div class="pic-row"><div class="pic-field"><label>${t("Street", "الشارع")}${star}</label><input name="address1" value="${v("address1")}" autocomplete="address-line1" maxlength="160" ${must}></div>
      <div class="pic-field"><label>${t("Building number or name", "رقم المبنى أو اسمه")}${star}</label><input name="building" value="${v("building")}" maxlength="40" ${must}></div></div>
      <div class="pic-field"><label>${t("Apartment / floor / landmark (optional)", "الشقة / الدور / علامة مميزة (اختياري)")}</label><input name="address2" value="${v("address2")}" maxlength="160"></div>` : ""}`;
}

function setDial(f, country) { f.phoneCountry.value = country; f.phoneCountry.dispatchEvent(new Event("change")); }
export function bindContactFields(form) {
    const f = form.elements;
    bindPhone(form, "phone"); bindPhone(form, "phone2");      // before the checks below, so they see digits only
    form.noValidate = true;      // our own messages, under each field, instead of the browser's
    form.addEventListener("input", (e) => { e.target.dataset.touched = "1"; if (e.target.getAttribute("aria-invalid")) showProblem(form, e.target); });
    form.addEventListener("focusout", (e) => { if (e.target.name && (e.target.value || e.target.dataset.touched)) showProblem(form, e.target); });
    if (!f.countryCode) return;
    const showRegions = (selected) => {
        const has = !!(REGIONS[f.countryCode.value] || []).length;
        f.regionCode.innerHTML = regionOptions(f.countryCode.value, selected); f.regionCode.disabled = !has; $("regionField").hidden = !!f.countryCode.value && !has;
    };
    showRegions(f.regionCode.value);
    f.countryCode.addEventListener("change", () => { showRegions(""); clearProblem(f.regionCode); if (!f.phone.value) setDial(f, f.countryCode.value); });
    if ($("locateBtn")) $("locateBtn").addEventListener("click", () => locateCustomer(form, showRegions));
}

/** What each field must be, in the customer's language. The server applies the same rules (server/address.js). */
function fieldProblem(form, el) {
    const f = form.elements; const text = el.value.trim();
    if (el.disabled) return "";
    if (!text && !(el.required || (el === f.phoneCountry && f.phone.value) || (el === f.phone2Country && f.phone2.value))) return "";
    switch (el.name) {
        case "fullName": return text.length >= 2 ? "" : t("Enter your full name, at least 2 letters.", "يُرجى كتابة الاسم بالكامل، حرفين على الأقل.");
        case "phoneCountry": case "phone2Country": return text ? "" : t("Choose the country code of your phone.", "يُرجى اختيار مفتاح دولة الهاتف.");
        case "phone": case "phone2": {
            const c = form.elements[el.name + "Country"].value; const n = text && libphonenumber.parsePhoneNumberFromString(text, c || undefined);
            if (n && n.isValid() && ["MOBILE", "FIXED_LINE_OR_MOBILE"].includes(n.getType())) return "";
            if (!c) return t("Choose the country code of your phone.", "يُرجى اختيار مفتاح دولة الهاتف."); const where = countryNames(S.lang).of(c) || c;
            return t(`This is not a real mobile number in ${where}.`, `هذا ليس رقم هاتف محمول حقيقيًا في ${where}.`) + " " + phoneRuleText(c);
        }
        case "email": return /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z0-9-]{2,}$/.test(text) ? "" : t("Enter a full email address in English letters, like name@example.com.", "يُرجى كتابة البريد الإلكتروني كاملًا بحروف إنجليزية، مثل ⁦name@example.com⁩");
        case "countryCode": return text ? "" : t("Choose your country from the list.", "يُرجى اختيار الدولة من القائمة.");
        case "regionCode": return text ? "" : t("Choose your state or governorate from the list.", "يُرجى اختيار الولاية أو المحافظة من القائمة.");
        case "city": return text.length >= 2 ? "" : t("Enter your city or area, at least 2 letters.", "يُرجى كتابة المدينة أو المنطقة، حرفين على الأقل.");
        case "address1": return text.length >= 3 ? "" : t("Enter the street name, at least 3 characters.", "يُرجى كتابة اسم الشارع، 3 أحرف على الأقل.");
        case "building": return text ? "" : t("Enter the building number. If it has none, write its name or a landmark.", "يُرجى كتابة رقم المبنى. إن لم يكن له رقم، فاسمه أو علامة مميزة.");
        case "postal": return /^[\p{L}\p{N}][\p{L}\p{N} -]{1,11}$/u.test(text) ? "" : t("The postal code has 2 to 12 letters or numbers only. It can also be left empty.", "الرمز البريدي من 2 إلى 12 حرفًا أو رقمًا فقط، ويمكن تركه فارغًا.");
        default: return "";
    }
}
function clearProblem(el) { el.removeAttribute("aria-invalid"); el.removeAttribute("aria-describedby"); const p = $("problem-" + el.name); if (p) p.remove(); }
/** Red field with its rule under it, or back to normal. False when something is wrong. */
function showProblem(form, el) {
    const text = fieldProblem(form, el); clearProblem(el); if (!text) return true;
    const p = document.createElement("p"); p.className = "pic-wrong"; p.id = "pic-problem-" + el.name; p.textContent = text;
    el.closest(".pic-field").append(p); el.setAttribute("aria-invalid", "true"); el.setAttribute("aria-describedby", p.id);
    return false;
}
/** Checks every field and goes to the first wrong one. */
export function checkContactFields(form) {
    const wrong = [...form.elements].filter((el) => el.name && el.closest(".pic-field") && !showProblem(form, el));
    if (wrong.length) { wrong[0].focus({ preventScroll: true }); wrong[0].closest(".pic-field").scrollIntoView({ block: "center", behavior: "smooth" }); }
    return !wrong.length;
}

export function readContactFields(form) {
    const out = {}; const fd = new FormData(form);
    ["fullName", "phoneCountry", "phone", "phone2Country", "phone2", "email", "countryCode", "regionCode", "city", "address1", "building", "address2", "postal"].forEach((k) => { if (fd.get(k) != null) out[k] = String(fd.get(k)); });
    return out;
}

/** The phone's own position, only after the customer presses the button and agrees in the phone's own question. */
async function locateCustomer(form, showRegions) {
    const btn = $("locateBtn"), msg = $("locateMsg"), f = form.elements;
    const say = (text) => { msg.textContent = text; };
    if (!navigator.geolocation) return say(t("This browser cannot share a location. Please type your address.", "هذا المتصفح لا يشارك الموقع. يُرجى كتابة عنوانك."));
    btn.disabled = true; say(t("Finding your location…", "جاري تحديد موقعك…"));
    try {
        const pos = await new Promise((ok, no) => navigator.geolocation.getCurrentPosition(ok, no, { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 }));
        const { latitude: lat, longitude: lng } = pos.coords; const accuracy = Math.round(pos.coords.accuracy);
        addressLocation = { lat, lng, accuracy };
        let a = null, failed = false; const off = S.config.places === "off";      // off: no address service is set, so the position goes alone
        try { a = off ? null : await lookUpAddress(addressLocation); } catch (e) { failed = true; console.warn("Locate:", e); }
        if (a) {
            if (REGIONS[a.countryCode]) { f.countryCode.value = a.countryCode; showRegions(a.regionCode || ""); if (!f.phone.value) setDial(f, a.countryCode); }
            if (a.address1 && a.address1 !== f.address1.value) f.building.value = "";       // a number typed for another street
            for (const k of ["city", "address1", "building", "postal"]) if (a[k]) f[k].value = a[k];
            [...f].forEach((el) => { if (el.getAttribute("aria-invalid")) showProblem(form, el); });
        }
        const missing = `<em>${t("not on the map, please type it below", "غير موجود على الخريطة، اكتبه بالأسفل")}</em>`;
        const far = (m) => (m < 1000 ? `${m} ${t("m", "متر")}` : `${(m / 1000).toFixed(1)} ${t("km", "كم")}`);
        const place = (x, sure) => (!x ? "" : esc(x.text) + (x.metres > sure ? ` <small>(${t(`approximate, nearest known: ${far(x.metres)} away`, `تقريبي، أقرب معروف على بعد ${far(x.metres)}`)})</small>` : ""));
        const region = a && a.regionCode ? regionLabel(REGIONS[a.countryCode].find((r) => r[0] === a.regionCode)) : a && a.state;
        const rows = [[t("Coordinates", "الإحداثيات"), `<span dir="ltr">${lat.toFixed(6)}, ${lng.toFixed(6)}</span>`]].concat(a ? [
            [t("Country", "الدولة"), esc(countryNames(S.lang).of(a.countryCode))], [t("State / governorate", "الولاية / المحافظة"), region ? place({ text: region, metres: a.seen.state.metres }, 5000) : ""], [t("City / area", "المدينة / المنطقة"), place(a.seen.city, 500)],
            [t("Street", "الشارع"), place(a.seen.street, 100)], [t("Building", "المبنى"), a.building ? esc(a.building) : place(a.seen.building, -1)], [t("Postal code", "الرمز البريدي"), esc(a.postal)],
            ...(a.seen.near ? [[t("Near", "بالقرب من"), `${esc(a.seen.near.text)} <small>(${far(a.seen.near.metres)})</small>`]] : [])] : off ? [] : [[t("Address", "العنوان"), failed ? `<em>${t("could not be loaded", "تعذر تحميله")}</em>` : missing]]);
        msg.innerHTML = `<b>${t("Your location", "موقعك")}</b><span class="pic-place">${rows.map(([k, x]) => `<span>${k}</span><span dir="auto">${x || missing}</span>`).join("")}</span>
            ${off ? t("Your position will go with this order. Please type your address below.", "يُرفق موقعك بهذا الطلب. يُرجى كتابة العنوان بالأسفل.") : a ? t("We filled in what is near you. Please check every field and complete the rest.", "ملأنا ما هو قريب منك. راجع كل خانة وأكمل الباقي.") : failed ? t("We have your position, but the address service did not answer. Press the button to try again, or type your address below.", "عرفنا موقعك، لكن خدمة العناوين لم ترد. اضغط الزر للمحاولة مرة أخرى، أو اكتب عنوانك بالأسفل.")
                : t("We have your position, but the map has no written address there. Please type your address below.", "عرفنا موقعك، لكن الخريطة لا تعرف عنوانًا مكتوبًا هنا. يُرجى كتابة عنوانك بالأسفل.")}
            <br>${t(`Accuracy: about ${accuracy} m`, `الدقة: حوالي ${accuracy} متر`)}${accuracy > 150 ? " · " + t("this is not precise, so check the address carefully", "الدقة ضعيفة، فراجع العنوان جيدًا") : ""}
            · <button type="button" class="pic-link" id="pic-locateRemove">${t("Do not send my position", "لا ترسل موقعي")}</button>${off ? "" : "<br><small>© OpenStreetMap contributors</small>"}`;
        $("locateRemove").addEventListener("click", () => { addressLocation = null; say(t("Your position will not be sent. The address you typed stays.", "لن يُرسل موقعك. العنوان المكتوب يبقى كما هو.")); });
    } catch (e) {
        say(e && e.code === 1 ? t("Location is not allowed for this app. You can allow it in the phone's settings, or type your address.", "الموقع غير مسموح لهذا التطبيق. يمكنك السماح به من إعدادات الهاتف، أو كتابة عنوانك.")
            : t("We could not find your location. Please type your address.", "تعذر تحديد موقعك. يُرجى كتابة عنوانك."));
    } finally { btn.disabled = false; }
}

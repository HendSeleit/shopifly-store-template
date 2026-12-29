import { parsePhoneNumberFromString } from "libphonenumber-js/max";
import REGIONS from "./regions.json" with { type: "json" };      // Unicode CLDR: { "EG": [["c", "Cairo", "القاهرة"], ...], ... }
import { SETTINGS } from "../store.settings.js";
import { HttpError, clean, isEmail } from "./core.js";

const names = new Intl.DisplayNames(["en"], { type: "region" });
const err = (m) => { throw new HttpError(400, m); };

/** A mobile number that can really exist in its country, written the international way; "" when nothing was typed. */
function readPhone(value, country, message) {
  const text = clean(value, 25);
  if (!text) return "";
  const n = parsePhoneNumberFromString(text, country || undefined);
  if (!n || !n.isValid() || !["MOBILE", "FIXED_LINE_OR_MOBILE"].includes(n.getType())) err(message);
  return n.formatInternational();
}

/** Contact and address details from a form. Anything typed must be right; `required` decides what may be left out. */
export function readContact(c, { required = false, address = false } = {}) {
  c = c || {};
  const code = clean(c.countryCode, 2).toUpperCase(); const dial = clean(c.phoneCountry, 2).toUpperCase() || code;
  if (code && !Object.hasOwn(REGIONS, code)) err("Choose your country from the list.");
  const dial2 = clean(c.phone2Country, 2).toUpperCase() || dial;
  if ((dial && !Object.hasOwn(REGIONS, dial)) || (dial2 && !Object.hasOwn(REGIONS, dial2))) err("Choose the country code of your phone.");
  const regions = code ? REGIONS[code] : []; const regionCode = clean(c.regionCode, 8).toLowerCase();
  const region = regionCode ? regions.find((r) => r[0] === regionCode) : null;
  if (regionCode && !region) err("Choose your state or governorate from the list.");
  const out = {
    fullName: clean(c.fullName, 80), phoneCountry: dial,
    phone: readPhone(c.phone, dial, "One of the mobile numbers is not a real number in its country."),
    phone2Country: dial2, phone2: readPhone(c.phone2, dial2, "One of the mobile numbers is not a real number in its country."),
    email: SETTINGS.askEmail ? clean(c.email, 254).toLowerCase() : "", countryCode: code, country: code ? names.of(code) : "", regionCode, region: region ? region[1] : "",
    city: clean(c.city, 60), address1: clean(c.address1, 160), building: clean(c.building, 40), address2: clean(c.address2, 160), postal: clean(c.postal, 12),
  };
  if (out.email && !isEmail(out.email)) err("Please enter a valid email address.");
  if (out.postal && !/^[\p{L}\p{N}][\p{L}\p{N} -]{1,11}$/u.test(out.postal)) err("The postal code has 2 to 12 letters or numbers only. It can also be left empty.");
  if (required) {
    if (out.fullName.length < 2) err("Enter your full name, at least 2 letters.");
    if (!out.phone) err("One of the mobile numbers is not a real number in its country.");
    if (SETTINGS.askEmail && !out.email) err("Please enter a valid email address.");
  }
  if (required && address) {
    if (!code) err("Choose your country from the list.");
    if (regions.length && !region) err("Choose your state or governorate from the list.");
    if (out.city.length < 2) err("Enter your city or area, at least 2 letters.");
    if (out.address1.length < 3) err("Enter the street name, at least 3 characters.");
    if (!out.building) err("Enter the building number. If it has none, write its name or a landmark.");
  }
  return out;
}

/** The phone's position the customer chose to send, or null. */
export function readLocation(v) {
  if (v == null) return null;
  const lat = Number(v.lat), lng = Number(v.lng), accuracy = Math.round(Number(v.accuracy));
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) err("The location is not valid.");
  return { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)), accuracy: Number.isFinite(accuracy) && accuracy >= 0 ? accuracy : null };
}

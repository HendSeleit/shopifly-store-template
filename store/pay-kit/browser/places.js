/*
  From a position to a written address. This one file is all there is to replace for another map service.
  A new service goes into SERVICES below, and its name into PLACES in the wrangler file. It gets { lat, lng } and a language, and gives a list like Photon's (GeoJSON features:
  geometry.coordinates [lng, lat], and properties countrycode, state, city, district, street, housenumber, postcode, type, name), nearest or not: addressFrom() sorts them.
  A service with a key must be asked by the SERVER (a new route in server/index.js), so the key never reaches the page.
*/
import { S } from "./core.js";
let REGIONS = null;
export const setRegions = (list) => { REGIONS = list; };

const plainName = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f\u064b-\u0652]/g, "").toLowerCase().replace(/\b(governorate|province|emirate|region|state|of|al|ad|ash|as|az|el)\b/g, " ")
    .replace(/(محافظة|إمارة|امارة|منطقة|ولاية)/g, " ").replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي").replace(/[^\p{L}\p{N}]+/gu, "");

const regionNamed = (countryCode, state) => (state ? REGIONS[countryCode].find((r) => plainName(r[1]) === plainName(state) || (r[2] && plainName(r[2]) === plainName(state))) : null);

/**
 * Puts one address together from the places around the customer, nearest first.
 * The form gets only what is close enough to be true. `seen` holds the nearest of each kind with its distance, to show it marked as approximate.
 */
function addressFrom(features, { lat, lng, accuracy }) {
    const places = features.map((x) => ({ ...x.properties, metres: Math.hypot((x.geometry.coordinates[1] - lat) * 111320, (x.geometry.coordinates[0] - lng) * 111320 * Math.cos(lat * Math.PI / 180)) }))
        .filter((p) => REGIONS[String(p.countrycode || "").toUpperCase()]).sort((a, b) => a.metres - b.metres);
    if (!places.length) return null;
    const countryCode = places[0].countrycode.toUpperCase(); const same = places.filter((p) => p.countrycode.toUpperCase() === countryCode);
    const nearest = (get) => { const p = same.find(get); return p ? { text: String(get(p)), metres: Math.round(p.metres) } : null; };
    const within = (x, metres) => (x && x.metres <= metres ? x.text : "");
    const district = nearest((p) => p.district || p.locality || (["district", "locality"].includes(p.type) ? p.name : "")), town = nearest((p) => p.city || (p.type === "city" ? p.name : "") || p.county);
    const parts = [district, town].filter((x) => x && x.metres <= Math.max(2000, town ? town.metres : 0));
    const city = parts.length ? { text: [...new Set(parts.map((x) => x.text))].join(", "), metres: Math.max(...parts.map((x) => x.metres)) } : null;
    const state = nearest((p) => p.state), number = nearest((p) => p.housenumber), postal = nearest((p) => p.postcode);
    // The nearest known building can be a neighbour's, so its number is filled in only when the customer is standing at it.
    const building = accuracy <= 20 ? within(number, 15) : "";
    const ownStreet = building ? same.find((p) => p.housenumber).street : "";
    const street = ownStreet ? { text: ownStreet, metres: number.metres } : nearest((p) => p.street || (p.type === "street" ? p.name : ""));
    const region = regionNamed(countryCode, state && state.text);
    return { countryCode, state: state ? state.text : "", regionCode: region ? region[0] : "", city: within(city, 2000).slice(0, 60), address1: within(street, 300).slice(0, 160), building: building.slice(0, 40), postal: within(postal, 2000).slice(0, 12),
        seen: { state, city, street, building: number && number.metres <= 100 ? number : null, near: nearest((p) => !["street", "city", "district", "state", "country"].includes(p.type) && p.name) } };
}
/**
 * Photon by komoot, OpenStreetMap data (https://photon.komoot.io). It refuses connections from Cloudflare's servers, so the customer's browser asks it.
 * Its public server is for occasional use: a paid service has to replace it before the store opens to the public.
 * Gives the address, null when nothing is known there, and throws when the service does not answer.
 */
async function photon(at, lang, tries) {
    const url = "https://photon.komoot.io/reverse?" + new URLSearchParams({ lat: at.lat.toFixed(6), lon: at.lng.toFixed(6), limit: 50, radius: 30, lang });
    for (;;) {
        const stop = new AbortController(); const timer = setTimeout(() => stop.abort(), 8000);
        try { const r = await fetch(url, { signal: stop.signal, referrerPolicy: "no-referrer", credentials: "omit" }); if (!r.ok) throw new Error("Address service: " + r.status); return (await r.json()).features || []; }
        catch (e) { if (--tries < 1) throw e; }
        finally { clearTimeout(timer); }
        await new Promise((ok) => setTimeout(ok, 1200));
    }
}
/*
  ===== AZURE MAPS GOES HERE =====
  Not written yet. Planned: the page asks this store's own server (a new "POST place" in server/index.js, for signed-in customers, with rateLimit), and the server asks Azure Maps
  with the secret AZURE_MAPS_KEY. Then: SERVICES = { photon, azure }, "PLACES": "azure" in the wrangler file, and the line "© OpenStreetMap contributors" in address.js is
  replaced by what Azure Maps asks for. The key never reaches the page.
*/
const SERVICES = { photon };
const ask = (at, lang, tries) => { const f = SERVICES[S.config.places]; if (!f) throw new Error("no address service: " + S.config.places); return f(at, lang, tries); };
export async function lookUpAddress(at) {
    const [mine, other] = S.lang === "ar" ? ["default", "en"] : ["en", "default"];
    const a = addressFrom(await ask(at, mine, 2), at);
    if (a && !a.regionCode) {      // English spellings of governorates differ ("Aj Jiza"), so the local name is tried too
        try { const b = addressFrom(await ask(at, other, 1), at); if (b && b.countryCode === a.countryCode) a.regionCode = b.regionCode; } catch (e) { console.warn("Region name:", e); }
    }
    return a;
}


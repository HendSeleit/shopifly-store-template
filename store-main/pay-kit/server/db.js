import { env } from "cloudflare:workers";
/** This deployment's own database (checkout-db.js). Every call runs alone, start to finish. */
const stub = () => { if (!env.CHECKOUT_DB) { const e = new Error("The database is not connected to this Worker (CHECKOUT_DB binding is missing)."); e.status = 503; e.expose = true; throw e; } return env.CHECKOUT_DB.getByName("store"); };
export const db = new Proxy({}, { get: (_, name) => (...args) => stub()[name](...args) });

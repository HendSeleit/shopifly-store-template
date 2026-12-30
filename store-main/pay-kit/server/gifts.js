import { db } from "./db.js";
import { SETTINGS } from "../store.settings.js";
import { HttpError, cleanMultiline, newId, rateLimit, refundsOpen, units } from "./core.js";
import { openAtPi, seen } from "./refunds.js";

/* A gift in Pi: the owner's own choice, to someone who signed in to this store. The same road as a refund (refunds.js): written down once, opened at Pi, signed on the owner's device, "arrived" only when Pi's public network shows it. It belongs to no order. */
/** body: { key: a new uuid for each press, to: the person's id in the store, amount, message } */
export async function createGift({ env, user, body }) {
  if (!refundsOpen()) throw new HttpError(403, "Gifts are closed on this network."); const key = String(body.key || ""); if (!/^[0-9a-f-]{36}$/.test(key)) throw new HttpError(400, "Please open the window again.");
  const text = String(body.amount ?? "").trim(), amount = Number(text); if (!/^\d{1,9}(\.\d{1,7})?$/.test(text) || !(units(amount) > 0n)) throw new HttpError(400, "Write the amount as a number, with 7 decimals at most.");
  await rateLimit(user.uid, "gift", 60, 3600); const who = SETTINGS.person ? await SETTINGS.person(env, String(body.to || "")) : null; if (!who) throw new HttpError(404, "This person has not signed in to the store yet."); if (who.uid === user.uid) throw new HttpError(409, "A gift cannot be sent to your own account.");
  const now = Date.now(), r = await db.createGift({ id: newId("R-"), key, kind: "gift", uid: who.uid, username: who.name, person: String(body.to), orderId: "", payment: "", amount, message: cleanMultiline(body.message, 300), from: null, to: null, status: "waiting", createdAt: now, updatedAt: now });
  if (r.problem) throw new HttpError(409, "Please open the window again."); return { existing: r.existing, transfer: await openAtPi(r.transfer) };
}
export const gifts = async () => ({ open: refundsOpen(), gifts: (await db.gifts(100)).map(seen) });

/*
  Refunds as Pi's own App-to-User payment: from the APP's wallet, to the customer's uid, written down at Pi with this
  app's server key. Pi answers with the payment's number and both wallets.
    https://developers.minepi.com/docs/api-reference/PlatformAPI          POST /payments, /complete, /cancel, incomplete_server_payments
    https://pi-apps.github.io/pi-sdk-docs/Launch                          on Mainnet: "selected mainnet apps", after "an application for an
                                                                          Outgoing Wallet". (PaymentsAdvanced still says Testnet only.)
  The wallets are linked to the app by Pi, not by the store. Which wallet sends is Pi's word alone: "from_address" of each payment. No wallet
  address is written in this code or its settings. Until Pi links one, Pi refuses the payment: it is closed, nothing is sent, no key is asked for.
  Pi's own server library signs with the secret of the app's wallet. This server never has that secret. It builds the same
  transaction as that library (https://github.com/pi-apps/pi-nodejs, src/index.ts: app's wallet, customer's wallet, amount, the
  payment's number as memo), the owner's own device signs it on sign.html, and only the signed transaction comes back here.
  A signature of any other wallet is refused, so a personal wallet can never pay for the app.

  Tried and refused by Pi on 2026-12-25: Pi.Wallet.submitTransaction(xdr), "App unauthorized to call this message".
*/
import { Account, Asset, Keypair, Memo, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { HttpError, chainOf, getApiKey, piRequest, units } from "./core.js";
import { storeDetails } from "./invoice.js";

const SECONDS = 300;                                        // approved later than this, the transaction is refused by the network
const LATE = 60 * 1000;                                     // its servers may be this far from each other
const LONG = 60 * 60 * 1000;                                // and when a mistake could pay twice, they are given this long to agree
const ADDRESS = /^G[A-Z2-7]{55}$/;
const ask = (path, method = "GET", body) => piRequest("/payments" + path, { method, auth: "Key " + getApiKey(), body });
const unreachable = () => new HttpError(502, "Pi did not answer. Please try again.");

async function chain(url) {
  let res;
  try { res = await fetch(chainOf().horizon + url); if (res.status === 404) return null; if (res.ok) return await res.json(); } catch (e) { console.error("Pi public network:", e); }
  throw new HttpError(502, "Pi's public network did not answer. Please try again.");
}
const isFor = (p, t) => p && typeof p.identifier === "string" && p.user_uid === t.uid && p.direction === "app_to_user" && p.network === chainOf().name
  && units(p.amount) === units(t.amount) && ADDRESS.test(p.from_address || "") && ADDRESS.test(p.to_address || "") && p.metadata && p.metadata.transfer === t.id;

/** What the app's wallet has, as the public network shows it. from: the address Pi itself named in an earlier transfer. */
export async function balance(from) { const a = ADDRESS.test(from || "") ? await chain("/accounts/" + from) : null; const b = a && (a.balances || []).find((x) => x.asset_type === "native"); return b ? Number(b.balance) : null; }

/** Cancelled at Pi, so it does not stand in the way of the next one. Only for a payment whose transaction can no longer arrive. */
export async function cancel(paymentId) {
  const r = await ask("/" + encodeURIComponent(paymentId) + "/cancel", "POST"); if (r.ok) return true;
  const p = await ask("/" + encodeURIComponent(paymentId)); return !!(p.ok && p.data && p.data.status && p.data.status.cancelled);
}

/**
 * Writes the payment down at Pi. -> { paymentId, from, to } or { reason } when Pi refuses it.
 * statusOf(id): the status of another transfer of this store, or null. Pi allows one unfinished payment at a time.
 */
export async function open(t, statusOf) {
  for (let round = 0; round < 2; round++) {
    const r = await ask("", "POST", { payment: { amount: t.amount, memo: (await storeDetails()).name + (t.kind === "gift" ? " gift" : " refund " + t.orderId), metadata: { transfer: t.id }, uid: t.uid } });
    if (r.ok) {
      if (isFor(r.data, t)) return { paymentId: r.data.identifier, from: r.data.from_address, to: r.data.to_address };
      const none = r.data && r.data.identifier && !r.data.from_address;      // Pi took it, but this app has no wallet to send from
      console.error(none ? "Payout: no outgoing wallet" : "Payout: Pi's answer does not match the request"); if (r.data && r.data.identifier) await cancel(r.data.identifier); return { reason: none ? "no_wallet" : "unexpected_answer" };
    }
    if (r.status >= 500) throw unreachable();
    const code = String((r.data && (r.data.error || r.data.error_name)) || r.status).slice(0, 60); console.error("Payout refused:", code);
    const list = await ask("/incomplete_server_payments"); const unfinished = (list.ok && list.data && list.data.incomplete_server_payments) || [];
    const mine = unfinished.find((p) => isFor(p, t)); if (mine) return { paymentId: mine.identifier, from: mine.from_address, to: mine.to_address };      // the first answer was lost on the way
    if (!unfinished.length) return { reason: code };
    for (const p of unfinished) {
      const status = p.metadata && p.metadata.transfer ? await statusOf(p.metadata.transfer) : null;
      if (status === "sent") return { reason: "another_recording" };      // its money arrived, and Pi has not recorded it yet
      if (status === "waiting") return { reason: "another_waiting" };
      if (status !== "cancelled" || p.transaction) return { reason: "made_elsewhere" };      // never cancelled blindly: it may have been sent
      if (!(await cancel(p.identifier))) return { reason: code };
    }
  }
  return { reason: "try_again" };
}

/** The app wallet's next number. Read BEFORE asking whether the transfer arrived: then it is either found, or a second one is refused. */
export async function nextNumber(t) {
  const account = await chain("/accounts/" + t.from);
  if (!account) throw new HttpError(409, "The app's wallet is not active on this network yet.");
  return String(account.sequence);
}
export async function build(t, number) {
  if (!(await chain("/accounts/" + t.to))) throw new HttpError(409, "The customer's wallet is not active on this network yet.");
  const fee = String(((await chain("/fee_stats")) || {}).last_ledger_base_fee || "");
  if (!/^\d{1,7}$/.test(fee)) throw new HttpError(502, "Pi's public network did not answer. Please try again.");
  const tx = new TransactionBuilder(new Account(t.from, number), { fee, networkPassphrase: chainOf().name })
    .addOperation(Operation.payment({ destination: t.to, asset: Asset.native(), amount: t.amount.toFixed(7) })).addMemo(Memo.text(t.paymentId)).setTimeout(SECONDS).build();
  return { xdr: tx.toXDR(), fee: Number(fee) / 1e7, hash: hashOf(tx), expires: Number(tx.timeBounds.maxTime) * 1000, seq: tx.sequence };
}
const hashOf = (tx) => [...tx.hash()].map((b) => b.toString(16).padStart(2, "0")).join("");

/** What came back from the owner's device: exactly the transaction built here, signed once by the app's wallet. -> its text, or an error */
export function checkSigned(t, xdr) {
  let tx = null; try { tx = TransactionBuilder.fromXDR(String(xdr || ""), chainOf().name); } catch { /* not a transaction */ }
  if (!tx || !tx.operations || !t.hash || hashOf(tx) !== t.hash) throw new HttpError(409, "This is not the transaction that was prepared. Nothing was sent.");
  if (tx.signatures.length !== 1 || !Keypair.fromPublicKey(t.from).verify(tx.hash(), tx.signatures[0].signature)) throw new HttpError(409, "It was not signed by the app's wallet. Nothing was sent.");
  return tx.toXDR();
}
/** Hands it to Pi's public network. -> null when it was taken or the answer is not known, or the network's reason for refusing it. */
export async function send(xdr) {
  let res, data = null;
  try { res = await fetch(chainOf().horizon + "/transactions", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "tx=" + encodeURIComponent(xdr) }); data = await res.json(); }
  catch (e) { console.error("Pi public network:", e.message); return null; }
  if (res.status !== 400) return null;
  const codes = (data && data.extras && data.extras.result_codes) || {};
  return String((codes.operations || []).find((x) => x !== "op_success") || codes.transaction || "").replace(/[^a-z_]/gi, "").slice(0, 40) || null;      // no reason given: not known
}
/** Every transaction of this transfer that was handed over and whose end is not known: the last one, and those before it. A new one never makes the store forget them. */
export const unsettled = (t) => [...(t.earlier || []), ...(t.askedAt && t.hash ? [{ hash: t.hash, expires: t.expires || t.askedAt + SECONDS * 1000, seq: t.seq }] : [])];
/** The next transaction would carry the same number as all of these, or an earlier one: the network takes only one of them. */
export const sameNumber = (t, number) => !!number && unsettled(t).every((x) => x.seq && BigInt(number) < BigInt(x.seq));
const lookAt = async (t, hash) => { const x = t.paymentId ? await chain("/transactions/" + hash) : null; return x && x.memo === t.paymentId ? { hash, successful: x.successful === true, at: Date.parse(x.created_at) || Date.now() } : null; };
/** One that this server prepared and handed over, and that arrived. Asked by its own number: no clock and no list is needed. -> { hash, at } or null */
export async function handedOver(t) {
  for (const { hash } of unsettled(t)) { const x = await lookAt(t, hash); if (x && x.successful) return x; }
  return null;
}
/**
 * What was handed over can never arrive any more. The public network's own clock says so, not the store's: its last closed ledger is later than
 * the transaction's time. Each is looked up once more, after that. If the network is behind, or does not say its time, the answer is no.
 * number: the wallet's number the next transaction would be built on. While it is still before theirs, the next one carries the same number and
 * the network takes only one of them: a minute is enough. If it moved past, something was sent and may be one of these, on a server that does
 * not show it yet: an hour. Without a number (a cancelling, after which the same amount could be opened anew) always an hour.
 */
export async function isOver(t, number) {
  const list = unsettled(t); if (!list.length) return !t.askedAt;
  const closed = Date.parse(((await chain("/")) || {}).history_latest_ledger_closed_at); const wait = sameNumber(t, number) ? LATE : LONG;
  for (const x of list) {
    const seen = await lookAt(t, x.hash); if (seen && seen.successful) return false;
    if (!seen && !(closed > x.expires + wait)) return false;      // seen and failed: it is over, whatever the time
  }
  return true;
}
/** The transaction carries this payment's number. */
export async function isPaidBy(t, hash) {
  const x = await chain("/transactions/" + hash);
  if (!x) throw new HttpError(502, "Pi's public network did not answer. Please try again.");      // listed but not readable yet: not known, which is not "no"
  return x.memo === t.paymentId;
}

/** Tells Pi it is finished. -> true only when Pi says so. */
export async function complete(t, txid) {
  const path = "/" + encodeURIComponent(t.paymentId); const r = await ask(path + "/complete", "POST", { txid });
  const p = r.ok ? r : await ask(path);
  return !!(p.ok && p.data && p.data.status && p.data.status.developer_completed && !p.data.status.cancelled && (r.ok || (p.data.transaction && p.data.transaction.txid === txid)));
}

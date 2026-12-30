import { Keypair, TransactionBuilder } from "@stellar/stellar-sdk";

/*
  Signs one transfer on the owner's own device, the way Pi's own server library does it (https://github.com/pi-apps/pi-nodejs).
  The key comes in as an argument, is used once, and is never part of what comes out: not the result, not an error.
*/
export class SignError extends Error { constructor(code) { super(code); this.code = code; } }
const stroops = (n) => { const [a, b = ""] = String(typeof n === "number" ? n.toFixed(7) : n).split("."); return BigInt(a + b.padEnd(7, "0")); };

/** want: what the page shows: { amount, fee, paymentId }. Anything else inside the transaction, and it is not signed. */
export function signTransfer({ xdr, chainName, want, key }) {
  let tx = null; try { tx = TransactionBuilder.fromXDR(xdr, chainName); } catch { throw new SignError("changed"); }
  const [op] = tx.operations || [];
  const same = op && tx.operations.length === 1 && op.type === "payment" && op.asset.isNative() && !op.source && stroops(op.amount) === stroops(want.amount) && BigInt(tx.fee) === stroops(want.fee)
    && tx.memo.type === "text" && new TextDecoder().decode(typeof tx.memo.value === "string" ? new TextEncoder().encode(tx.memo.value) : tx.memo.value) === want.paymentId && tx.signatures.length === 0 && tx.timeBounds && Number(tx.timeBounds.maxTime) > 0;
  if (!same) throw new SignError("changed");
  let pair = null; try { pair = Keypair.fromSecret(key); } catch { throw new SignError("not_a_key"); }
  if (pair.publicKey() !== tx.source) throw new SignError("other_wallet");
  tx.sign(pair);
  return tx.toXDR();
}

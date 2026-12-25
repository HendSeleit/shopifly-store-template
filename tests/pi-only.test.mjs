// القالب لمتاجر باي فقط. تشغيل: node --test tests/pi-only.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker from "../src/index.js";
test("لا نوع آخر ولا مفتاح شركة دفع", async () => {
  for (const f of ["src/index.js", "wrangler.toml", "README.md"]) assert.doesNotMatch(readFileSync(new URL("../" + f, import.meta.url), "utf8"), /PAYMENT_API_KEY|external/i, f);
  const get = async (env) => (await worker.fetch(new Request("https://x.test/health"), env)).json();
  assert.deepEqual(await get({ STORE_NAME: "a", STORE_TYPE: "external", PI_API_KEY: "x" }), { ok: true, store: "a", type: "pi", kv: false, secret: true, secretName: "PI_API_KEY" });
  assert.equal((await get({})).secret, false);
});

// يجهّز ملفات نافذة الدفع وصفحة التوقيع في public/pay قبل النشر. يعمل وحده مع أمر النشر.
import fs from "node:fs"; import { build } from "esbuild";
const out = "public/pay", kit = "pay-kit/browser/"; for (const f of fs.existsSync(out) ? fs.readdirSync(out) : []) if (/^pi-/.test(f)) fs.rmSync(`${out}/${f}`); fs.mkdirSync(out, { recursive: true });
const common = { bundle: true, minify: true, platform: "browser", target: ["safari15", "chrome100"], legalComments: "eof", logLevel: "warning", outdir: out };
await build({ ...common, entryPoints: { "pi-checkout": kit + "checkout.js", "pi-owner": kit + "owner.js" }, format: "esm", splitting: true, chunkNames: "pi-part-[hash]" });
await build({ ...common, entryPoints: { "pi-phone": kit + "phone.js" }, format: "iife" });
await build({ ...common, entryPoints: { "pi-sign": kit + "sign.js" }, format: "iife" });
fs.copyFileSync(kit + "checkout.css", out + "/pi-checkout.css"); fs.copyFileSync(kit + "sign.html", out + "/pi-sign.html"); for (const x of ["html", "css"]) fs.copyFileSync(kit + "phone." + x, `${out}/pi-phone.${x}`);

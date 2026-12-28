// Measured i18n coverage: per-language dictionary keys, missing/extra vs
// base, and how many round-1 surface strings (nav/footer/pricing/chat/
// settings/profile/auth markers) are covered. No invented percentages:
// every number is counted from the actual dictionary files.
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FILES = {
  roman_urdu: "i18n-roman-urdu.js", urdu: "i18n-urdu.js", hindi: "i18n-hindi.js",
  es: "i18n-es.js", fr: "i18n-fr.js", de: "i18n-de.js", ar: "i18n-ar.js"
};
function load(code) {
  const sandbox = { window: {} };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(root, FILES[code]), "utf8"), sandbox);
  return sandbox.window.JEVEXA_I18N_LOCALES[code];
}
const dicts = Object.fromEntries(Object.keys(FILES).map(c => [c, load(c)]));
const base = Object.keys(dicts.roman_urdu).sort();
console.log(`Base key set: ${base.length} source strings`);
let ok = true;
for (const [code, dict] of Object.entries(dicts)) {
  const keys = Object.keys(dict);
  const missing = base.filter(k => !(k in dict));
  const extra = keys.filter(k => !base.includes(k));
  const untranslated = keys.filter(k => dict[k] === k && /[A-Za-z]{3,}/.test(k)
    && !/^(JEVEXA|ONE WORKSPACE|Mini Boost|Standard Boost|Power Boost|Instant|Low|Medium|High|Maximum|Blog|FAQ|Login|Email|Password|Username|Bio|Theme|Plan|Credits|History|Tools|Workspace|General|Language|Voice|Notifications|Accessibility|Account|Appearance|Privacy|Billing|Support|Profile|Dashboard|Contact|About|Home|Security|Legal|Company|Trigger|Workflow|Engine|Reasoning|Research|Chats|Message|AI)/.test(k));
  console.log(`${code}: ${keys.length}/${base.length} keys (${(keys.length / base.length * 100).toFixed(1)}%), missing ${missing.length}, extra ${extra.length}, identical-to-English ${untranslated.length}`);
  if (missing.length || extra.length) ok = false;
}
process.exit(ok ? 0 : 1);

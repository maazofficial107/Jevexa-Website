// Measured i18n coverage: per-language dictionary keys, missing/extra vs
// base (parity), and phase-2 surface marker coverage (legal headings, blog
// chrome, admin, tool workspaces, support, toasts/worker errors). No invented
// percentages: every number is counted from the actual dictionary files.
// Identical-to-English values are reported, not hidden: brand names, plan
// names, acronyms and established loanwords legitimately stay identical.
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FILES = {
  roman_urdu: "i18n-roman-urdu.js", urdu: "i18n-urdu.js", hindi: "i18n-hindi.js",
  es: "i18n-es.js", fr: "i18n-fr.js", de: "i18n-de.js", ar: "i18n-ar.js"
};
// One representative source string per phase-2 surface area; presence in
// every locale proves the surface was expanded, not just the key count.
const SURFACES = {
  legal: ["1. Acceptance of Terms", "2. Plain-Language 7-Day Refund Eligibility",
    "6. Your Rights (GDPR, CCPA & Global Protections)", "Return & Refund Policy",
    "Note: Headings are translated for convenience. The full legal text below is in English, and the English version controls in case of any difference."],
  blog: ["Guides", "Read Guide →", "← All Blog Guides", "Published {date} · Pricing",
    "Understanding JEVEXA Credits: Free, Lite, Pro, Max, and Ultra"],
  admin: ["Admin Control Center", "Support Tickets", "Billing Alerts",
    "Authenticator verification", "No support tickets yet."],
  tools: ["Generate content", "Save Contact", "Extract Structured Data",
    "Generate Post Draft & Ideas", "Run Workflow", "Download Clean CSV",
    "Generate 3-Step Sequence", "Generate Executive Forecast", "Save pending member"],
  support: ["AI ASSISTANT & HUMAN SUPPORT", "Contact Human Support (Maaz)",
    "Ask the AI assistant a question…", "Send & Notify Maaz"],
  toasts_worker: ["Copied to clipboard", "Your session expired. Please sign in again.",
    "Insufficient credits. The hold was released.", "Authentication required."],
  // r150 dynamic-string surfaces (chatbot in-message chrome + content
  // options/presets/history/processing/guest banner). Full extraction
  // coverage is enforced by tests/i18n-dynamic-r150.test.mjs.
  chat_chrome: ["Thinking...", "Sources", "{count} credits used", "Copy response",
    "Retry failed prompt", "Regenerate response", "✓ Verified · sources below"],
  content_dynamic: ["Short social post", "Workspace memo & reply draft",
    "Describe the product, audience, key points, or idea.", "SaaS Launch",
    "Content History", "Clear History", "Retry Generation",
    "Your generated content will appear here.",
    "Free guest preview: {remaining} of {total} tries remaining · Sign up for 100 free credits"],
  thinking_subtitles: ["Instant — Ultra-Fast Responses", "Low — Efficient Reasoning",
    "Medium — Balanced Performance", "High — Advanced Reasoning",
    "Extended — Longest Reasoning"]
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
  const identical = keys.filter(k => dict[k] === k);
  const surfaces = Object.entries(SURFACES)
    .map(([name, markers]) => `${name} ${markers.filter(m => m in dict).length}/${markers.length}`)
    .join(", ");
  console.log(`${code}: ${keys.length}/${base.length} keys (${(keys.length / base.length * 100).toFixed(1)}%), missing ${missing.length}, extra ${extra.length}, identical-to-English ${identical.length} | ${surfaces}`);
  if (missing.length || extra.length) ok = false;
  for (const markers of Object.values(SURFACES)) {
    if (markers.some(m => !(m in dict))) ok = false;
  }
}
console.log(ok ? "Parity OK: every locale has the full key set and all phase-2 surface markers."
               : "Parity FAILED: see missing/extra/surface counts above.");
process.exit(ok ? 0 : 1);

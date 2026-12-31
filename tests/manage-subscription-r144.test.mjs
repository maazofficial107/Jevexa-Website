// r144: Manage-subscription message polish. Owner-approved wording for
// the no_polar_subscription path (manual/test account, no real purchase):
// exactly "You don't have an active paid subscription yet." with no
// processor name in the user-facing message, localised in every locale.
// Server code/logic and the real-subscriber portal path are unchanged
// (covered by checkout-portal-r117 portal-success + guard tests).
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const read = (rel) => readFile(new URL(`../${rel}`, import.meta.url), "utf8");
const MSG = "You don't have an active paid subscription yet.";
const OLD = "No Polar billing account exists for this account yet, so there is no billing portal to open.";

test("r144 server: no_polar_subscription error is the professional message, no Polar name", async () => {
  const polar = await read("polar.mjs");
  assert.match(polar, /code:"no_polar_subscription",\s*\n?\s*error:"You don't have an active paid subscription yet\."/);
  assert.ok(!polar.includes(OLD), "old message must be gone from server");
});

test("r144 frontend: both portal paths show localised message, never server text, for this code", async () => {
  const script = await read("script.js");
  assert.ok(script.includes(`JEVEXA_I18N.t("${MSG}")`), "script.js localised message");
  assert.ok(!script.includes(OLD), "old message must be gone from script.js");
  const nav = await read("nav-auth.js");
  assert.ok(nav.includes(`JEVEXA_I18N.t("${MSG}")`), "nav-auth.js localised message");
  assert.match(nav, /if \(code === 'no_polar_subscription'\) \{/);
  assert.ok(!nav.includes(OLD), "old message must be gone from nav-auth.js");
  // Upgrade fallback to checkout and downgrade-to-support guard unchanged.
  const portalFn = script.slice(script.indexOf("async function openPolarBillingPortal"));
  assert.ok(portalFn.slice(0, 2600).includes("window.location.assign(`/checkout?plan="), "upgrade fallback kept");
  assert.match(nav, /PLAN_RANK\[fallbackPlan\] < PLAN_RANK\[currentPlan\]/);
});

test("r144 i18n: new message translated x7, no Polar name, parity 1692", async () => {
  const files = {
    roman_urdu: "i18n-roman-urdu.js", urdu: "i18n-urdu.js", hindi: "i18n-hindi.js",
    es: "i18n-es.js", fr: "i18n-fr.js", de: "i18n-de.js", ar: "i18n-ar.js"
  };
  const dicts = {};
  for (const [code, file] of Object.entries(files)) {
    const sandbox = { window: {} };
    vm.createContext(sandbox);
    vm.runInContext(await read(file), sandbox);
    dicts[code] = sandbox.window.JEVEXA_I18N_LOCALES?.[code];
  }
  const base = Object.keys(dicts.roman_urdu).sort();
  assert.equal(base.length, 1692, "dictionary parity count");
  for (const [code, dict] of Object.entries(dicts)) {
    assert.deepEqual(Object.keys(dict).sort(), base, `${code} parity`);
    assert.equal(typeof dict[MSG], "string", `${code} missing message`);
    assert.notEqual(dict[MSG], MSG, `${code} message untranslated`);
    assert.doesNotMatch(dict[MSG], /Polar/, `${code} message names processor`);
    assert.ok(!(OLD in dict), `${code} old key must be replaced`);
  }
});

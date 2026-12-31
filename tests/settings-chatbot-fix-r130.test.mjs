import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
const read=(p)=>fs.readFileSync(new URL(`../${p}`,import.meta.url),"utf8");
const credits=read("credits.js"), script=read("script.js"), mig=read("supabase/migrations/README.md");
const files={roman_urdu:"i18n-roman-urdu.js",urdu:"i18n-urdu.js",hindi:"i18n-hindi.js",es:"i18n-es.js",fr:"i18n-fr.js",de:"i18n-de.js",ar:"i18n-ar.js"};
const dicts={};
for(const [code,file] of Object.entries(files)){const s={window:{}};vm.runInNewContext(read(file),s);dicts[code]=s.window.JEVEXA_I18N_LOCALES[code];}

test("r130: cancelled pill honest, not Failed",()=>{
  assert.match(credits,/cancel\/i\.test\(String\(meta\?\.sendError/);
  assert.match(credits,/\? 'Cancelled' : \(meta\?\.sendError \? 'Failed' : 'Not sent'\)/);
});
test("r130: Roman Urdu privacy fully localized",()=>{
  assert.equal(dicts.roman_urdu["Privacy & Data Controls"],"Razdaari aur Data Controls");
  assert.equal(dicts.roman_urdu["Privacy Policy"],"Razdaari Policy");
});
test("r130: username hint truth + legal notice x7 parity 1902",()=>{
  const hint="Display label shown on your profile. Usernames are unique — if yours is taken, you will be asked to choose another.";
  const notice="Legal pages (Terms, Privacy Policy, AI Disclaimer) are currently available in English only. The English version is the official version.";
  assert.ok(script.includes(hint)); assert.ok(script.includes(notice));
  assert.doesNotMatch(script,/Usernames are not unique yet/);
  for(const [code,d] of Object.entries(dicts)){
    assert.equal(Object.keys(d).length,1902,`${code} count`);
    assert.ok(d[hint] && d[hint]!==hint,`${code} hint`);
    assert.ok(d[notice] && d[notice]!==notice,`${code} notice`);
  }
});
test("r130: migration docs truth 47 numbered, #1-#44 applied, #45/#46/#47 prepared not applied",()=>{
  assert.match(mig,/\*\*47 numbered migrations\*\*/);
  assert.match(mig,/#1–#44 are all\s+applied/);
  assert.match(mig,/20261231000300_crm_email_flagship/);
  assert.match(mig,/20261231000400_workflow_persistence/);
  assert.match(mig,/#45 guest device\+IP claim\s+and #46 team invites prepared, NOT applied/);
  assert.match(mig,/renumbered\s+to #45/);
  assert.match(mig,/#46[\s\S]{0,160}20261231000600/);
  assert.match(mig,/#46 team invites prepared, NOT applied[\s\S]{0,160}verified backup/);
  assert.doesNotMatch(mig,/was never applied/);
});

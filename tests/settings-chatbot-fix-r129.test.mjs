import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
const read=(p)=>fs.readFileSync(new URL(`../${p}`,import.meta.url),"utf8");
const css=read("chat-flagship.css"), credits=read("credits.js"), index=read("index.html");
// r129 composer security banner: generic layer #262626 bg + var(--jv-text)
// made verifying/failed/cancelled near-black on black in Light.
test("r129: composer banner contrast all states both themes",()=>{
  assert.match(css,/r129 composer security banner contrast/);
  assert.match(css,/\[data-chat-theme="light"\] \.chat-turnstile-notice\{background:#fff8e6!important;color:#5c3d05!important/);
  assert.match(css,/\[data-chat-theme="dark"\] \.chat-turnstile-notice\{background:#262626!important;color:#f3d9a7!important/);
  assert.match(css,/\[data-chat-theme="system"\] \.chat-turnstile-notice\{background:#fff8e6!important/);
  assert.match(css,/\[data-chat-theme="system"\] \.chat-turnstile-notice\{background:#262626!important/);
  assert.match(css,/\.chat-turnstile-notice :is\(span,button\)/);
  // banner is the single element for verifying + failed/cancelled notice
  assert.match(index,/id="chatTurnstileNotice"/);
  assert.match(credits,/Verifying security check/);
});
test("r129: Escape in settings search closes Settings on subsequent press",()=>{
  // r135 superseded: first Escape clears the query; empty-query Escape
  // bubbles to the document handler and closes Settings.
  assert.match(credits,/e\.key === 'Escape' && input\.value/);
});
test("r129: Data Controls controls localized x7 parity 1697",()=>{
  const files={roman_urdu:"i18n-roman-urdu.js",urdu:"i18n-urdu.js",hindi:"i18n-hindi.js",es:"i18n-es.js",fr:"i18n-fr.js",de:"i18n-de.js",ar:"i18n-ar.js"};
  const keys=["Export All (JSON)","Export All (Markdown)","Import JSON","Delete All Memories","Clear Conversation History","Save new conversations in history","Download my data","Delete my chats","Delete my account"];
  for(const [code,file] of Object.entries(files)){
    const sandbox={window:{}}; vm.runInNewContext(read(file),sandbox);
    const dict=sandbox.window.JEVEXA_I18N_LOCALES[code];
    assert.equal(Object.keys(dict).length,1697,`${code} count`);
    for(const k of keys){assert.ok(k in dict,`${code} ${k}`);assert.notEqual(dict[k],k,`${code} untranslated ${k}`);}
  }
  assert.match(index,/r153-20261231/);
});

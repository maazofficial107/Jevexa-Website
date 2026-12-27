import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read=(p)=>readFileSync(new URL("../"+p,import.meta.url),"utf8");
test("r98p expired access token silently refreshes via stored refresh token",()=>{
  const s=read("script.js");
  assert.match(s,/JEVEXA_REFRESH_SESSION/);
  assert.match(s,/refreshSession\(\{ refresh_token: refreshToken \}\)/);
  assert.match(s,/JEVEXA_CLEAR_STALE_AUTH/);
  const c=read("credits.js");
  assert.match(c,/await window\.JEVEXA_REFRESH_SESSION\?\.\(\)/);
  assert.doesNotMatch(c,/supabaseClient\?\.auth\?\.refreshSession\?\.\(\)/);
});
test("r98p invalid refresh: clean signed-out, draft preserved one-tap",()=>{
  const c=read("credits.js");
  assert.match(c,/jevexa_pending_chat_prompt/);
  assert.match(c,/JEVEXA_CLEAR_STALE_AUTH\?\.\(\)/);
  assert.match(c,/your saved message is ready\. Tap send/);
  assert.match(c,/error\.status === 401[\s\S]{0,400}JEVEXA_REFRESH_SESSION/);
});
test("r98p sidebar compact + toast above composer",()=>{
  const css=read("chat-flagship.css");
  assert.match(css,/r98p sidebar compact/);
  assert.match(css,/body:has\(#chatbotWindow\.open\) \.toast\{bottom:calc\(118px/);
  const idx=read("index.html");
  assert.ok(idx.indexOf('class="chat-tools-row"') < idx.indexOf('id="chatHistoryHeading"'),"Tools row near New Chat/Search");
});

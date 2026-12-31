import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
const read=(p)=>fs.readFileSync(new URL(`../${p}`,import.meta.url),"utf8");
const css=read("chat-flagship.css"), credits=read("credits.js"), index=read("index.html");

// r131 defect 1 (live r130): stale "Verifying security check…" banner
// remained >10s after Cancelled terminal + prompt restored.
test("r131: stale verifying banner cleared on cancel/fail/terminal",()=>{
  // helper clears ONLY the verifying state, keeps honest error notice
  const start=credits.indexOf("function clearTurnstileNotice()");
  const end=credits.indexOf("const TURNSTILE_PREWARM_AWAIT_MS");
  assert.ok(start>0 && end>start);
  const src=credits.slice(start,end);
  const run=(text)=>{
    const notice={hidden:false}, noticeText={textContent:text};
    const sandbox={turnstileNotice:notice,turnstileNoticeText:noticeText};
    vm.runInNewContext(src+";clearStaleVerifyingNotice();",sandbox);
    return {hidden:notice.hidden,text:noticeText.textContent};
  };
  assert.deepEqual(run("Verifying security check…"),{hidden:true,text:""});
  const err=run("Security verification expired. Please retry the security check.");
  assert.equal(err.hidden,false); assert.match(err.text,/expired/);
  // abort/cancel handler clears immediately
  assert.match(credits,/activeChatRequestId = null;\s*\n\s*clearStaleVerifyingNotice\(\);\s*\n\s*removeTyping\(\);/);
  // acquire throws (prewarm cancel + unavailable) clear before throwing
  assert.match(credits,/if \(signal\?\.aborted\) \{ clearTurnstileNotice\(\); throw new Error\('Security check cancelled\.'\); \}/);
  assert.match(credits,/JEVEXA_REQUEST_TURNSTILE !== 'function'\) \{\s*\n\s*clearTurnstileNotice\(\);/);
  // guest finally covers cancel early-returns, newer request owns banner
  assert.match(credits,/if \(!activeChatRequestId \|\| activeChatRequestId === requestId\) clearStaleVerifyingNotice\(\);/);
  // signed-in finally both branches + outer catch
  assert.match(credits,/else if \(!activeChatRequestId\) \{[\s\S]{0,300}clearStaleVerifyingNotice\(\);/);
  assert.ok((credits.match(/clearStaleVerifyingNotice\(\)/g)||[]).length>=6);
  // Turnstile itself untouched: token still required, no bypass
  assert.match(credits,/await acquireChatTurnstileToken\(guestCtrl\.signal\)/);
  assert.match(credits,/await acquireChatTurnstileToken\(currentAbortController\.signal\)/);
});

// r131 defect 2 (live r130): Light Personalization "No memories saved
// yet" dark strip, low contrast (light overrides omitted list rows).
function lum(hex){const c=[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16)/255).map(v=>v<=0.03928?v/12.92:((v+0.055)/1.055)**2.4);return 0.2126*c[0]+0.7152*c[1]+0.0722*c[2];}
function ratio(a,b){const [x,y]=[lum(a),lum(b)].sort((m,n)=>n-m);return (x+0.05)/(y+0.05);}
test("r131: memories empty strip contrast both themes + system",()=>{
  assert.match(css,/r131 Personalization memories strip contrast/);
  assert.match(css,/\[data-chat-theme="light"\] \.chat-custom-pane \.chat-memory-list>\*\{background:#f7f7f7!important;color:#1a1a1a!important/);
  assert.match(css,/\[data-chat-theme="light"\] \.chat-memory-empty\{color:#4d4d4d!important/);
  assert.match(css,/\[data-chat-theme="dark"\] \.chat-memory-empty\{background:#2a2a2a!important;color:#c9c9c9!important/);
  assert.match(css,/\[data-chat-theme="system"\] \.chat-custom-pane \.chat-memory-list>\*\{background:#f7f7f7!important/);
  assert.match(css,/\[data-chat-theme="system"\] \.chat-memory-empty\{background:#2a2a2a!important;color:#c9c9c9!important/);
  assert.match(css,/#chatbotWindow \.chat-memory-empty\{margin:0;padding:12px 14px/);
  // WCAG AA normal text >= 4.5:1 for the pinned pairs
  assert.ok(ratio("#4d4d4d","#f7f7f7")>=4.5, `light ${ratio("#4d4d4d","#f7f7f7")}`);
  assert.ok(ratio("#c9c9c9","#2a2a2a")>=4.5, `dark ${ratio("#c9c9c9","#2a2a2a")}`);
  assert.ok(ratio("#1a1a1a","#f7f7f7")>=4.5);
  // old broken pair really was failing (regression guard documentation)
  assert.ok(ratio("#4d4d4d","#2a2a2a")<4.5);
  assert.match(index,/r164-20270101/);
});

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
const html = readFileSync(path.join(root, "index.html"), "utf8");
const credits = readFileSync(path.join(root, "credits.js"), "utf8");
const flagshipCss = readFileSync(path.join(root, "chat-flagship.css"), "utf8");

test("Create image is a first-class locked row in composer menu and Tools popover", () => {
  assert.match(html, /id="chatPlusMenu"[\s\S]*?id="chatCreateImageRow"[\s\S]*?Create image/);
  assert.match(html, /id="chatCreateImage"[^>]*>[\s\S]*?Create image/);
  // Flag-OFF honest label visible to guest/Free/paid, with upgrade path.
  assert.match(html, /Standard 12 credits Lite\+ · Quality 45 Pro\+ · coming soon/);
  assert.doesNotMatch(html, /id="chatCreateImage" hidden/);
  assert.match(credits, /IMAGE_COMING_SOON_NOTICE = 'Image generation is coming soon on paid plans \(Standard 12 \/ Quality 45\)\. No credits were used\./);
});

test("Standard/Quality picker with locked states and aspect selector", () => {
  assert.match(html, /id="chatImageModeBar" hidden/);
  assert.match(html, /data-image-quality="standard"[^>]*>[\s\S]*?Standard · 12 credits[\s\S]*?Lite\+/);
  assert.match(html, /data-image-quality="quality"[^>]*>[\s\S]*?Quality · 45 credits[\s\S]*?Pro\+/);
  for (const ratio of ["1:1", "16:9", "9:16", "4:3", "3:4"]) {
    assert.match(html, new RegExp(`<option value="${ratio.replace(":", "\\:")}"`));
  }
  assert.match(credits, /standard: \{ credits: 12, label: 'Standard', requiredPlan: 'Lite'/);
  assert.match(credits, /quality: \{ credits: 45, label: 'Quality', requiredPlan: 'Pro'/);
  assert.match(credits, /btn\.classList\.toggle\('is-locked', !eligible\)/);
  assert.match(credits, /showImageUpgrade\(q, btn\)/);
});

test("Pre-send image price is flat in menu/mode bar, no estimate footer (r125)", () => {
  assert.match(credits, /imagePriceLabel\(\)/);
  assert.match(credits, /`\$\{opt\.label\} image · \$\{opt\.credits\} credits`/);
  // Owner removed the decimal draft-estimate footer entirely; the flat
  // 12/45 price stays in the + menu row and the image mode bar.
  assert.doesNotMatch(credits, /Draft estimate/);
  assert.doesNotMatch(html, /id="chatCreditEstimate"/);
  assert.ok(html.includes("Standard 12 credits · Lite+ | Quality 45 · Pro+"));
  assert.match(html, /id="chatImageModePrice"[^>]*>Standard image · 12 credits</);
});

test("Payload sends explicit image mode, quality and aspect", () => {
  assert.match(credits, /imageMode: true,\s*\n\s*mode: 'image',\s*\n\s*imageQuality: imageRequestQuality,\s*\n\s*imageAspectRatio: imageRequestAspect,\s*\n\s*aspectRatio: imageRequestAspect/);
  // Explicit mode works even when the prompt has no image-intent wording.
  assert.match(credits, /const isImageRequest = imageMode \|\| detectClientImageIntent/);
  assert.match(credits, /`\/image \$\{text\}`/);
});

test("Flag ON guest/Free and locked quality get upgrade modal before any send", () => {
  const send = credits.slice(credits.indexOf("async function handleSend(options = {})"));
  const gate = send.indexOf("showImageUpgrade(imageRequestQuality)");
  const optimistic = send.indexOf("SYNCHRONOUS OPTIMISTIC SEND COMMIT");
  assert.ok(gate > -1 && optimistic > gate, "upgrade gate must run before optimistic bubble/guest tries");
  assert.match(credits, /JEVEXA_SHOW_UPGRADE_MODAL\(opt\.requiredPlan/);
  // Server-side plan rejection: upgrade CTA + draft restore.
  assert.match(credits, /error\.payload\?\.code === 'image_plan_required'[\s\S]*?restoreImageDraft\(\);[\s\S]*?showImageUpgrade\(planQuality\)/);
});

test("Regenerate on every result is labelled with its credit cost and resends explicitly", () => {
  assert.match(credits, /Regenerate · \$\{credits\} credits/);
  assert.match(credits, /buildRegenerateImageButton\(meta\)/);
  // Both dataUrl and archived/restored branches append it.
  assert.ok((credits.match(/buildRegenerateImageButton\(meta\)/g) || []).length >= 2);
  assert.match(credits, /function regenerateImageExplicit/);
  assert.match(credits, /pendingImageRequest = \{\s*\n\s*quality: q,/);
  // Draft + sending guards.
  assert.match(credits, /Your draft is kept — send or clear it before regenerating\./);
  assert.match(credits, /if \(sending \|\| isSendingRef\.current\) \{ setStatus\('Wait for the current reply/);
});

test("Every image error states charge outcome from the server released field", () => {
  assert.match(credits, /error\.payload\?\.released === true\) return '0 credits charged — reserved credits were released\.'/);
  assert.match(credits, /error\.payload\?\.released === false\) return 'Credit hold is being reconciled/);
  assert.match(credits, /const appendImageError = \(msg, \.\.\.rest\) => appendMessage\(withImageChargeLine\(msg\), \.\.\.rest\)/);
  // Quota branch restores the prompt (E2E regression) and keeps balance messaging.
  assert.match(credits, /image_quota_unavailable'[\s\S]*?appendImageError\(notice[\s\S]*?restoreImageDraft\(\);/);
  assert.match(credits, /const restoreImageDraft = \(\) => \{[\s\S]*?input\.value = text;/);
});

test("Archive failure warning and local dataUrl stripping when objectKey exists", () => {
  assert.match(credits, /could not be archived to your library — download it now to keep it\./);
  assert.match(credits, /function stripArchivedImageDataUrls/);
  assert.match(credits, /meta\.imageObjectKey && \(meta\.imageDataUrl/);
  assert.match(credits, /JSON\.stringify\(stripArchivedImageDataUrls\(chatSessions\.slice\(0, 50\)\)\)/);
});

test("Loader stage copy is neutral until server-confirmed and interval clears at 95", () => {
  assert.match(credits, /liveImageProgressStage" role="status">Creating your image…</);
  assert.doesNotMatch(credits, /Refining details\.\.\./);
  assert.match(credits, /if \(state\.currentPercent >= 95\) \{[\s\S]*?clearInterval\(state\.fallbackInterval\)/);
});

test("Homepage add-on is labelled Image attachment and result styling is calm neutral", () => {
  assert.match(html, /Image attachment \(<strong>\+2 credits<\/strong>\)/);
  assert.match(flagshipCss, /\.chat-image-mode-bar\{/);
  assert.match(flagshipCss, /\[data-chat-theme="light"\][\s\S]*?--jv-img-surface:#f4f4f4/);
  assert.match(flagshipCss, /\.chat-image-download-btn\{[^}]*min-height:44px/);
  assert.match(flagshipCss, /@media\(max-width:767px\)\{[\s\S]*?\.chat-image-loader-canvas\{max-height:min\(52dvh,320px\)\}/);
  // Bound at the r132 block: its focus-ring/HC box-shadows belong to
  // history-search/high-contrast, not image result styling (pinned below).
  const imageCss = flagshipCss.slice(flagshipCss.indexOf("Image creation picker + result"),
    flagshipCss.indexOf("r132 CSS fix round"));
  // Calm neutral in flagship CSS; the animated loading shimmer/blur
  // (owner 2026-12-28: professional 1-100% loading) lives in the base
  // styles.css loader rules and flagship must not kill it.
  assert.doesNotMatch(imageCss, /linear-gradient|radial-gradient|box-shadow:[^n]/);
  assert.doesNotMatch(imageCss, /\.chat-image-loader-shimmer\{[^}]*animation:none/);
  assert.doesNotMatch(imageCss, /\.chat-image-loader-aurora\{[^}]*display:none/);
  assert.match(imageCss, /\.chat-image-loader-aurora\{opacity:\.55;filter:blur\(26px\)\}/);
  assert.match(imageCss, /prefers-reduced-motion:reduce\)\{#chatbotWindow \.chat-image-loader-ring,#chatbotWindow \.chat-image-loader-shimmer/);
  const r132Css = flagshipCss.slice(flagshipCss.indexOf("r132 CSS fix round"));
  assert.doesNotMatch(r132Css, /linear-gradient|radial-gradient/);
  assert.doesNotMatch(r132Css, /chat-image/);
});

test("Loader: aspect-sized placeholder, 1-95 cap, 100 only on arrival, error charge line", () => {
  // Placeholder shape follows the selected aspect ratio.
  assert.match(credits, /function showImageProgressCard\(promptText = '', aspectRatio = '1:1'\)/);
  assert.match(credits, /data-aspect="\$\{safeAspect\}" style="aspect-ratio:\$\{canvasAspect\}"/);
  assert.equal((credits.match(/showImageProgressCard\(displayText, imageRequestAspect\)/g) || []).length, 2);
  // Percent curve caps at 95 while waiting; floors from server phases
  // also clamp to 95. 100 is set only in completeImageProgressCard,
  // called only when an image actually arrived (data or download URL).
  assert.match(credits, /const targetPct = Math\.min\(95,/);
  assert.match(credits, /imageProgressState\.currentPercent = Math\.min\(95, Math\.max\(imageProgressState\.currentPercent, info\.floor\)\)/);
  assert.match(credits, /async function completeImageProgressCard\(\) \{[\s\S]*?applyImageProgressDom\(100, 'Image ready!'\)/);
  assert.match(credits, /if \(result\?\.isImageGeneration && \(result\?\.imageDataUrl \|\| result\?\.imageDownloadUrl\)\) \{\s*await completeImageProgressCard\(\);/);
  assert.doesNotMatch(credits, /applyImageProgressDom\(100, '(?!Image ready!)/);
  // Error state states the charge outcome from the server released flag.
  assert.match(credits, /0 credits charged — reserved credits were released\./);
  assert.match(credits, /Credit hold is being reconciled/);
});

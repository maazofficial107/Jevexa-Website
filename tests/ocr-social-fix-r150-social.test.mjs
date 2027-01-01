// r150 Social Media Assistant fix round — regression tests for the
// 2026-12-31 deep-check findings (H1-H6, M1-M13, Low + live bugs).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  cleanSocialPost, extractSocialCues, buildLocalSocialDraft,
  normalizeSocialHooks, countSocialChars, composedSocialText,
  capSocialHashtags, detectSocialLanguage, canonicalSocialPlatform,
  SOCIAL_PLATFORM_LIMITS, SOCIAL_HASHTAG_CAPS, SOCIAL_TONES, SOCIAL_GOALS,
  buildCalendarEntry, calendarEntryComposed, isDuplicateCalendarEntry,
  removeCalendarEntry, updateCalendarEntry, calendarCsvText,
  validateScheduleDate, applyHookToBody, socialDraftUseState,
  serializeSocialDraft, parseSocialDraft, socialStorageKeysForOwner
} from "../social-copy.mjs";

const read = (p) => fs.readFileSync(new URL("../" + p, import.meta.url), "utf8");
const socialJs = read("social.js");
const workerJs = read("worker.js");
const indexHtml = read("index.html");
const stylesCss = read("styles.css");

test("H1: object {text,label} hooks and string hooks both survive cleaning", () => {
  const aiShaped = cleanSocialPost({
    platform: "linkedin",
    post_body: "Fresh sourdough boxes in Lahore on Fridays.",
    hooks: [
      { text: "Friday boxes are back", label: "Direct Hook" },
      { text: "Lahore, ready?", label: "Question Hook" },
      "Plain string hook"
    ],
    hashtags: ["#Sourdough"]
  }, "sourdough boxes Lahore");
  assert.equal(aiShaped.hooks.length, 3);
  assert.deepEqual(aiShaped.hooks[0], { text: "Friday boxes are back", label: "Direct Hook" });
  assert.deepEqual(aiShaped.hooks[2], { text: "Plain string hook", label: "" });
  assert.deepEqual(normalizeSocialHooks([{ text: "x" }, "y", "", null, 42]),
    [{ text: "x", label: "" }, { text: "y", label: "" }]);
  // Empty hooks stay empty so the UI can say so honestly.
  assert.match(socialJs, /No opening angle ideas for this draft yet/);
  assert.match(socialJs, /no hook variations returned this time/);
});

test("H6: canonical platform limits enforced on composed copy incl hashtags", () => {
  assert.deepEqual({ ...SOCIAL_PLATFORM_LIMITS },
    { linkedin: 3000, twitter: 280, instagram: 2200, facebook: 63206, threads: 500 });
  for (const [platform, limit] of Object.entries(SOCIAL_PLATFORM_LIMITS)) {
    const cleaned = cleanSocialPost({
      platform, platform_limit: 999999,
      post_body: "word ".repeat(Math.ceil(limit / 4) + 100),
      hooks: [], hashtags: ["#One", "#Two", "#Three", "#Four", "#Five", "#Six"]
    }, "topic", { platform });
    assert.equal(cleaned.platform_limit, limit, platform);
    assert.ok(cleaned.char_count <= limit, `${platform} composed ${cleaned.char_count} <= ${limit}`);
    assert.equal(cleaned.char_count,
      countSocialChars(composedSocialText(cleaned.post_body, cleaned.hashtags), platform));
    assert.equal(cleaned.truncated, true, platform);
  }
  // The exact audit probe: X 900 chars with platform_limit 3000.
  const probe = cleanSocialPost(
    { platform: "twitter", platform_limit: 3000, post_body: "x".repeat(900), hooks: [], hashtags: [] },
    "shoes", { platform: "twitter" });
  assert.equal(probe.platform_limit, 280);
  assert.ok(probe.char_count <= 280);
  // Facebook is 63206 everywhere — no 2500 fallback anywhere in Social code.
  assert.doesNotMatch(socialJs, /facebook:\s*2500|platformLimit = 2500/);
  assert.equal(buildLocalSocialDraft("Bakery update", "facebook", "professional", "updates", "").platform_limit, 63206);
  assert.equal(canonicalSocialPlatform("x"), "twitter");
});

test("H6: emoji-aware counting, X URL = 23, counter counts composed copy", () => {
  assert.equal(countSocialChars("a👋b", "linkedin"), 3);
  assert.equal(countSocialChars("👨‍👩‍👧", "linkedin"), 1); // one grapheme
  assert.equal(countSocialChars("hi https://example.com/a/very/long/path", "twitter"), 3 + 23);
  assert.equal(countSocialChars("👋", "twitter"), 2); // X weighted emoji
  assert.match(socialJs, /composedSocialText\(postBodyEl\.value, state\.currentPost\?\.hashtags/);
  assert.match(indexHtml, /id="socialCharCount"[^>]*aria-live="polite"/);
});

test("M8: hashtag caps per platform, explicit tags capped too", () => {
  assert.deepEqual({ ...SOCIAL_HASHTAG_CAPS },
    { linkedin: 5, twitter: 3, instagram: 30, facebook: 10, threads: 5 });
  const many = Array.from({ length: 30 }, (_, i) => `#Tag${i}`);
  for (const [platform, cap] of Object.entries(SOCIAL_HASHTAG_CAPS)) {
    assert.equal(capSocialHashtags(many, platform).length, cap, platform);
    const cues = extractSocialCues(`Bakery ${many.join(" ")}`, platform);
    assert.ok(cues.hashtags.length <= cap, `${platform} explicit ${cues.hashtags.length} <= ${cap}`);
    const draft = buildLocalSocialDraft(`Bakery ${many.join(" ")}`, platform, "casual", "engagement", "");
    assert.ok(draft.hashtags.length <= cap, platform);
  }
});

test("M13: all 5 tones and 4 goals produce meaningfully different local copy", () => {
  const topic = "Fresh sourdough boxes in Lahore on Fridays for Rs 1,200";
  const toneOutputs = SOCIAL_TONES.map(tone =>
    buildLocalSocialDraft(topic, "linkedin", tone, "engagement", "").post_body);
  assert.equal(new Set(toneOutputs).size, 5, toneOutputs.join("\n---\n"));
  const goalOutputs = SOCIAL_GOALS.map(goal =>
    buildLocalSocialDraft(topic, "facebook", "professional", goal, "Order now").post_body);
  assert.equal(new Set(goalOutputs).size, 4, goalOutputs.join("\n---\n"));
  // Empty CTA = no forced closing line.
  const noCta = buildLocalSocialDraft(topic, "linkedin", "professional", "engagement", "");
  assert.doesNotMatch(noCta.post_body, /Let us know what you think/);
  assert.equal(noCta.call_to_action, "");
});

test("M5: Roman Urdu and Urdu-script local fallback in the same language frame", () => {
  assert.equal(detectSocialLanguage("meri dukaan ke liye sale post"), "roman_urdu");
  assert.equal(detectSocialLanguage("ہماری دکان پر سیل شروع ہے"), "urdu");
  assert.equal(detectSocialLanguage("Fresh bread in Lahore"), "en");

  const roman = buildLocalSocialDraft("meri dukaan ke liye sale post", "twitter", "casual", "engagement", "");
  assert.equal(roman.language, "roman_urdu");
  assert.ok(!roman.hashtags.some(tag => /#Meri|#Liye|#Ke\b/i.test(tag)), roman.hashtags.join(" "));
  assert.match(roman.strategy_tip, /Basic local template draft hai/);
  assert.match(roman.hooks.map(h => h.text).join(" "), /Aap ka is baaray mein kya khayal hai\?/);

  const urdu = buildLocalSocialDraft("ہماری دکان پر سیل شروع ہے", "instagram", "casual", "engagement", "");
  assert.equal(urdu.language, "urdu");
  assert.ok(urdu.hashtags.some(tag => /[\u0600-\u06FF]/.test(tag)), urdu.hashtags.join(" "));
  assert.ok(!urdu.hashtags.includes("#SmallBusiness"));
  // Frontend sends the interface language to the server.
  assert.match(socialJs, /customSettings: \{ language: window\.JEVEXA_I18N\?\.getLanguage/);
});

test("H4: sample draft is inert; manual edit converts without sample hashtags", () => {
  const sample = { is_sample: true, post_body: "Sample body", sample_body: "Sample body", hashtags: ["#BusinessAI"] };
  assert.deepEqual(socialDraftUseState(sample, "Sample body"),
    { allowed: false, reason: "sample", isSample: true });
  assert.equal(socialDraftUseState(sample, "My own words").allowed, true);
  assert.equal(socialDraftUseState(sample, "My own words").reason, "edited_sample");
  assert.equal(socialDraftUseState({ is_sample: false }, "").allowed, false);
  // Copy/Export/Calendar all go through the guard; edit drops sample tags.
  assert.equal((socialJs.match(/guardUsableDraft\(\)/g) || []).length >= 4, true);
  assert.match(socialJs, /post\.hashtags = \[\];/);
  assert.match(socialJs, /sample hashtags removed/);
});

test("H5/M1: calendar stores full composed copy, dedupes, edits, deletes, exports", () => {
  const entry = buildCalendarEntry({
    id: "a1", platform: "instagram", body: "Sale starts Friday",
    hashtags: ["#Sale", "#Lahore"], scheduledFor: "2027-01-05",
    scheduledTime: "10:30", cta: "Order now", bestTime: "Mid-week early evening"
  });
  assert.equal(entry.composed_content, "Sale starts Friday\n\n#Sale #Lahore");
  assert.equal(calendarEntryComposed(entry), entry.composed_content);
  assert.equal(entry.scheduledTime, "10:30");
  assert.equal(entry.cta, "Order now");

  const same = buildCalendarEntry({
    id: "a2", platform: "instagram", body: "Sale starts Friday",
    hashtags: ["#Sale", "#Lahore"], scheduledFor: "2027-01-05"
  });
  assert.equal(isDuplicateCalendarEntry([entry], same), true);
  assert.equal(isDuplicateCalendarEntry([entry], { ...same, scheduledFor: "2027-01-06" }), false);

  const edited = updateCalendarEntry([entry], "a1", { content: "Sale starts Saturday" });
  assert.equal(edited[0].composed_content, "Sale starts Saturday\n\n#Sale #Lahore");
  assert.deepEqual(removeCalendarEntry([entry], "a1"), []);

  const csv = calendarCsvText([entry, { ...entry, id: "s1", is_sample: true }]);
  assert.match(csv, /^Platform,Date,Time,Status,Sample,Hashtags,Best Time,CTA,Content/);
  assert.match(csv, /#Sale #Lahore/);
  assert.match(csv, /"yes"/);
  assert.match(csv, /"no"/);
  // Formula injection still guarded.
  assert.match(calendarCsvText([{ ...entry, content: "=2+2", composed_content: "=2+2" }]), /"'=2\+2"/);

  // 30 Days renders 30 days; entries focusable with Edit/Delete actions.
  assert.match(socialJs, /const count = isMonth \? 30 : 7;/);
  assert.match(socialJs, /social-cal-edit-btn/);
  assert.match(socialJs, /social-cal-delete-btn/);
  assert.match(socialJs, /tabindex="0"/);
  assert.doesNotMatch(indexHtml, /id="socialViewMonthBtn" role="tab"/);
});

test("M1: schedule date validation is visible (past / too far / invalid)", () => {
  assert.deepEqual(validateScheduleDate("2026-12-30", "2026-12-31"), { ok: false, error: "past" });
  assert.deepEqual(validateScheduleDate("2028-06-01", "2026-12-31"), { ok: false, error: "too_far" });
  assert.deepEqual(validateScheduleDate("2027-02-30", "2026-12-31"), { ok: false, error: "invalid" });
  assert.deepEqual(validateScheduleDate("2027-01-15", "2026-12-31"), { ok: true, error: null });
  assert.match(socialJs, /That date is in the past/);
  assert.match(indexHtml, /id="socialScheduleTime"/);
});

test("M2/M3: draft persistence keys, autosave/restore, preset trap, undo", () => {
  assert.deepEqual(socialStorageKeysForOwner("user-1"),
    ["jevexa_social_calendar_cache:user-1", "jevexa_social_draft_cache:user-1"]);
  const roundTrip = parseSocialDraft(serializeSocialDraft({
    topic: "Bakery", platform: "threads", tone: "bold", goal: "clicks",
    cta: "Order", post_body: "Body", hashtags: ["#A", "#B", "#C", "#D", "#E", "#F"]
  }));
  assert.equal(roundTrip.topic, "Bakery");
  assert.equal(roundTrip.hashtags.length, 5); // threads cap
  assert.equal(parseSocialDraft("not json"), null);
  assert.equal(parseSocialDraft("{}"), null);

  assert.match(socialJs, /localStorage\.setItem\(scopedKey\(DRAFT_STORAGE_KEY\)/);
  assert.match(socialJs, /Draft restored from your last session/);
  assert.match(socialJs, /confirmOverwrite/);
  assert.match(socialJs, /Undo — restore previous draft/);
  // Preset: placeholder default, reset after load so re-select fires.
  assert.match(indexHtml, /<option value="">-- Choose a preset --<\/option>/);
  assert.doesNotMatch(indexHtml, /value="product_launch" selected/);
  assert.match(socialJs, /presetSelect\.value = '';/);
});

test("H2: quota released on every unsuccessful server exit", () => {
  const handler = workerJs.slice(workerJs.indexOf("async function handleSocialGenerate"),
    workerJs.indexOf("HANDLER: Business Analytics"));
  // reserve failure, safety block, AI failure, local fallback, settlement.
  assert.ok((handler.match(/releaseSocialQuota\(\)/g) || []).length >= 5, handler.match(/releaseSocialQuota/g)?.length);
  assert.match(handler, /safetyBlocked[\s\S]{0,120}releaseSocialQuota/);
  assert.match(handler, /unconfirmedSettlement !== true/);
  assert.match(handler, /insufficient_credits", "reservation_released/);
  // Billing rate unchanged: usage still calculated at the lite rate.
  assert.match(handler, /calculateUsageCredits\(\{\s*tier: "lite"/);
});

test("H3: stable idempotency requestId + honest unconfirmed settlement", () => {
  assert.match(socialJs, /pendingRequest/);
  assert.match(socialJs, /state\.pendingRequest\.fingerprint !== fingerprint/);
  assert.match(socialJs, /'Idempotency-Key': requestId/);
  assert.match(socialJs, /could not confirm whether credits were deducted/);
  assert.match(socialJs, /will not be charged twice for this draft/);
  assert.match(socialJs, /unconfirmedSettlement/);
  // The old false claim on timeout is gone.
  assert.doesNotMatch(socialJs, /timed out — no credits were deducted/);
});

test("M7/M10: visible limits + server allowlists close prompt injection", () => {
  assert.match(indexHtml, /id="socialTopic"[^>]*maxlength="2000"/);
  assert.match(indexHtml, /id="socialCta"[^>]*maxlength="300"/);
  assert.match(indexHtml, /id="socialTopicCount"/);
  assert.match(indexHtml, /id="socialCtaCount"/);
  assert.match(workerJs, /SOCIAL_TONES\.includes\(rawTone\)/);
  assert.match(workerJs, /SOCIAL_GOALS\.includes\(rawGoal\)/);
  assert.match(workerJs, /canonicalSocialPlatform\(body\?\.platform\)/);
  assert.match(workerJs, /cta\.length > SOCIAL_CTA_MAX/);
});

test("M9/M10/M11: session expiry, 402 Boost messaging, logout erasure, migration", () => {
  assert.match(socialJs, /Your session has expired — sign in again for Cloud AI/);
  assert.match(socialJs, /Add a Boost top-up or upgrade your plan/);
  assert.doesNotMatch(socialJs, /JEVEXA_SHOW_UPGRADE_MODAL\?\.\('Pro', 'Social Media Assistant credits'\)/);
  assert.match(socialJs, /function eraseSocialStorage/);
  assert.match(socialJs, /resetOnLogout:[\s\S]{0,600}eraseSocialStorage\(\)/);
  assert.match(socialJs, /migrateGuestCalendar/);
  assert.match(socialJs, /guest calendar draft\(s\) moved to your account calendar/);
});

test("M4/M12: plan-tier routing without rate change; fallback labelled Basic", () => {
  const handler = workerJs.slice(workerJs.indexOf("async function handleSocialGenerate"),
    workerJs.indexOf("HANDLER: Business Analytics"));
  assert.match(handler, /getGeminiModelsForTier\(routingTier, env\)/);
  assert.match(handler, /DEFAULT_OPENROUTER_MODELS\[routingTier\]/);
  assert.match(handler, /generation_mode: aiRan \? "cloud_ai" : "local_fallback"/);
  const fallback = buildLocalSocialDraft("Bakery update", "linkedin", "professional", "updates", "");
  assert.equal(fallback.is_local_fallback, true);
  assert.equal(fallback.quality_label, "Basic");
  assert.ok(fallback.quality_score <= 50);
  assert.match(socialJs, /Basic local template draft ready \(0 credits — Cloud AI was not used\)/);
});

test("M6: Social labels + dynamic strings exist in all 7 dictionaries (parity)", () => {
  const files = ["i18n-roman-urdu.js", "i18n-urdu.js", "i18n-hindi.js",
    "i18n-es.js", "i18n-fr.js", "i18n-de.js", "i18n-ar.js"];
  const required = [
    "Quick Draft Preset", "Closing Question / Note", "Opening Angle Ideas",
    "Professional & Authoritative", "Max Comments & Discussion",
    "Product Launch Announcement", "Schedule date", "Suggested Window:",
    "Hashtags:", "-- Choose a preset --",
    "This is the sample draft — generate your own post or edit the text first.",
    "Not enough credits for this generation. Add a Boost top-up or upgrade your plan, then try again."
  ];
  const counts = files.map(file => {
    const src = read(file);
    for (const key of required) {
      assert.ok(src.includes(JSON.stringify(key) + ":"), `${file} missing ${key}`);
    }
    // Unique keys, not raw /^ "/ lines: later round blocks re-declare
    // some keys, so line counts differ per file while key sets match.
    const keys = [...src.matchAll(/^\s*"((?:[^"\\]|\\.)*)"\s*:/gm)].map((m) => m[1]);
    return new Set(keys).size;
  });
  assert.equal(new Set(counts).size, 1, `dictionary parity counts: ${counts}`);
  assert.equal(counts[0], 1949, `dictionary parity counts: ${counts}`);
});

test("Low: Use Hook blank line, export empty/platform filename, mobile 16px", () => {
  assert.equal(applyHookToBody("\n\nOld opener\n\nBody", "New hook"), "New hook\n\nBody");
  assert.equal(applyHookToBody("", "Hook"), "Hook");
  assert.equal(applyHookToBody("Old\nBody", "Hook"), "Hook\nBody");
  assert.match(socialJs, /Social_Draft_\$\{platform\}_/);
  assert.match(socialJs, /draft text was not rewritten/);
  assert.match(socialJs, /generic suggestion/);
  assert.match(stylesCss, /@media \(max-width: 767px\) \{[\s\S]{0,400}body #socialWorkspace select,[\s\S]{0,300}font-size: 16px;/);
  // r146 dropdown sizing on desktop is untouched.
  assert.match(read("flagship-anim.css"), /#socialWorkspace select,#socialWorkspace input\[type="text"\]\{font-size:12\.5px/);
});

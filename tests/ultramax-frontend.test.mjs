import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { extractSocialCues } from "../social-copy.mjs";

const rootDir = process.cwd();
const read = (rel) => fs.readFileSync(path.join(rootDir, rel), "utf8");
const index = read("index.html");
const flagship = read("flagship.css");
const script = read("script.js");
const social = read("social.js");
const dataMgmt = read("data-mgmt.js");

test("UltraMax A1: homepage Featured pill cannot overlap the Pro heading", () => {
  // Pill stays absolutely positioned (styles.css); flagship (last in bundle)
  // reserves space above the Pro header instead.
  assert.match(flagship, /\.price-card\.popular\{padding-top:60px\}/);
  assert.match(index, /price-card glass popular[^>]*data-pricing-plan="pro"/);
  assert.match(index, /popular-badge[\s\S]{0,120}Featured plan/);
});

test("UltraMax A2: toast is fixed in-viewport with a polite live region", () => {
  assert.match(flagship, /\.toast\{position:fixed;left:50%;[^}]*bottom:calc\(24px \+ env\(safe-area-inset-bottom\) \+ var\(--keyboard-inset-bottom,0px\)\)/);
  assert.match(read("styles.css"), /\.toast\.show \{[^}]*transform: translateX\(-50%\) translateY\(0\);/);
  assert.match(index, /<div id="toast" class="toast" role="status" aria-live="polite" aria-atomic="true"><\/div>/);
  // showToast re-parents to <body> so no transformed ancestor traps `fixed`,
  // and never steals focus.
  assert.match(script, /if \(toast\.parentElement !== document\.body\) document\.body\.appendChild\(toast\);/);
  const showToastBody = script.slice(script.indexOf("function showToast"), script.indexOf("window.showToast"));
  assert.doesNotMatch(showToastBody, /\.focus\(/);
});

test("UltraMax A3: single FAQ block, unique questions, anchor offset", () => {
  assert.equal((index.match(/id="faq"/g) || []).length, 1);
  const questions = [...index.matchAll(/class="faq-question"[^>]*>(.*?)<\/button>/gs)]
    .map((m) => m[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
  assert.equal(questions.length, 10);
  assert.equal(new Set(questions).size, questions.length, "no duplicated FAQ questions");
  assert.match(flagship, /#faq\{scroll-margin-top:96px\}/);
  assert.match(flagship, /@media\(max-width:768px\)\{#faq\{scroll-margin-top:84px\}\}/);
});

test("UltraMax A4: no testimonial heading without quotes", () => {
  assert.doesNotMatch(index, /What early users say/);
  assert.match(index, />Built with early users</);
});

test("UltraMax A5: explicit weekday wins over generic best-time", () => {
  const start = social.indexOf("function respectExplicitWeekday");
  const end = social.indexOf("function deterministicClientSocial");
  assert.ok(start > -1 && end > start);
  const respectExplicitWeekday = new Function(
    "extractSocialCues",
    `${social.slice(start, end)}; return respectExplicitWeekday;`
  )(extractSocialCues);
  const saturdayOpening = "Our new cafe opens Saturday at 10am in Lahore";
  assert.equal(
    respectExplicitWeekday("Tuesday mid-morning (audience local time)", saturdayOpening),
    "Saturday mid-morning (audience local time)"
  );
  assert.equal(
    respectExplicitWeekday("Tue & Thu late morning (audience local time)", saturdayOpening),
    "Saturday late morning (audience local time)"
  );
  assert.equal(
    respectExplicitWeekday("Weekdays around midday (audience local time)", saturdayOpening),
    "Saturday around midday (audience local time)"
  );
  assert.equal(
    respectExplicitWeekday("Mid-week early afternoon (audience local time)", saturdayOpening),
    "Saturday early afternoon (audience local time)"
  );
  // No explicit weekday: suggestion unchanged. Already-correct day: unchanged.
  assert.equal(
    respectExplicitWeekday("Tuesday mid-morning (audience local time)", "Launching our cafe in Lahore"),
    "Tuesday mid-morning (audience local time)"
  );
  assert.equal(
    respectExplicitWeekday("Saturday mid-morning (audience local time)", saturdayOpening),
    "Saturday mid-morning (audience local time)"
  );
  // Applied to both the local generator and any server-returned best_time.
  assert.match(social, /best_time: respectExplicitWeekday\(bestTime, topic\)/);
  assert.match(social, /bestTimeEl\.textContent = respectExplicitWeekday\(/);
});

test("UltraMax A6: data summary counters describe cleaned (post-dedupe) rows", () => {
  const start = dataMgmt.indexOf("function parseDelimitedRecords");
  const end = dataMgmt.indexOf("\n    const state = {", start);
  assert.ok(start > -1 && end > start);
  const cleanDatasetLocally = new Function(
    `${dataMgmt.slice(start, end)}; return cleanDatasetLocally;`
  )();
  // Row 3 duplicates row 2's email; its uppercase email + ISO date would have
  // inflated emailsCleaned/datesFixed if counted before dedupe.
  const csv = [
    "Name,Email,Created_Date",
    "Alex,alex@example.com,11/04/2026",
    "Alex Again,ALEX@EXAMPLE.COM,2026-04-11",
    "Sarah,SARAH@EXAMPLE.COM,2026-11-08"
  ].join("\n");
  const result = cleanDatasetLocally(csv, {}, "Email");
  assert.equal(result.summary.originalCount, 3);
  assert.equal(result.summary.cleanedCount, 2);
  assert.equal(result.summary.duplicatesRemoved, 1);
  assert.equal(result.summary.emailsCleaned, 1, "only Sarah's kept row counts");
  assert.equal(result.summary.datesFixed, 0, "r147 ISO default: Sarah ISO date already ISO; Alex ambiguous slash date flagged, not guessed");
  // Rendered Cleaned Rows counter is authoritative from kept records.
  assert.match(dataMgmt, /state\.summary\.cleanedCount = state\.cleanedRecords\.length;/);
});

test("UltraMax A7: forgot-password view hides OAuth terms with OAuth buttons", () => {
  assert.match(index, /class="auth-oauth-terms"[^>]*>Continuing with Google or GitHub/);
  assert.match(script, /const oauthTerms = document\.querySelector\('\.auth-oauth-terms'\);/);
  assert.match(script, /if \(oauthTerms\) oauthTerms\.hidden = isResetView;/);
  assert.match(script, /if \(googleBtn\) googleBtn\.hidden = isResetView;/);
  assert.match(script, /if \(githubBtn\) githubBtn\.hidden = isResetView;/);
});

test("UltraMax A8: homepage has exactly one h1 with the hero text", () => {
  const h1s = [...index.matchAll(/<h1[^>]*>(.*?)<\/h1>/gs)];
  assert.equal(h1s.length, 1);
  const text = h1s[0][1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  assert.equal(text, "Do the work of a team. Pay for one workspace.");
});

test("UltraMax A9: r70 scroll-pause / mobile-blur rules and click guards intact", () => {
  assert.match(flagship, /html\.is-scrolling \.hero-ambient-aurora[^{]*\{animation-play-state:paused!important\}/);
  assert.match(flagship, /@media\(max-width:768px\)\{[\s\S]*?backdrop-filter:blur\(4px\) saturate\(120%\)/);
  assert.match(social, /if \(state\.isGenerating\) return;/);
  assert.match(dataMgmt, /if \(state\.isProcessing\) return null;/);
});

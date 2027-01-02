import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import worker from "../worker.js";

const readAsset = (relPath) => readFile(new URL(`../${relPath}`, import.meta.url), "utf8");

test("Visual Polish: dark workspace controls, OCR card, Analytics panels, and custom scrollbar tokens", async () => {
    const css = await readAsset("styles.css");

    // Undefined variable fix for Content history drawer
    assert.match(css, /--text-heading:\s*#/);
    assert.match(css, /--text-body:\s*#/);

    // Unified dark workspace input/textarea/select styling & light-theme opt-out
    assert.match(css, /\.tool-workspace,\s*[\s\S]*?color-scheme:\s*dark;/);
    assert.match(css, /html\[data-jevexa-theme="light"\]\s+\.tool-workspace[\s\S]*?color-scheme:\s*light;/);
    assert.match(css, /\.tool-workspace textarea\s*\{/);
    assert.match(css, /\.tool-workspace input\[type="date"\]::-webkit-calendar-picker-indicator/);

    // Explicit styling for OCR result card, Analytics panels, and RBAC matrix
    for (const selector of [
        ".ocr-result-card",
        ".ocr-meta-grid",
        ".ocr-table-wrap",
        ".ocr-totals-box",
        ".analytics-chart-box",
        ".report-section",
        ".forecast-scenarios-box",
        ".analytics-action-pill",
        ".rbac-matrix-table",
        ".content-history-item"
    ]) {
        assert.ok(css.includes(selector), `styles.css must style ${selector}`);
    }
});

test("Copy & UI Context Cleanup across index.html", async () => {
    const html = await readAsset("index.html");

    // Outdated "two tools / three releases / Verification pending" claims removed
    assert.doesNotMatch(html, /The other eight AI tools will roll out across three releases/i);
    assert.doesNotMatch(html, /The other eight tools are planned across three releases/i);
    assert.doesNotMatch(html, /<span>Verification pending<\/span>/i);
    assert.doesNotMatch(html, /Requires configured provider access/i);

    // OCR preview defaults match the loaded sample (Demo Cloud, $757.75).
    // r150: pre-JS placeholder previously disagreed with the loaded sample
    // (Apex/INV-2026-0842 vs Demo Cloud/INV-2026-8842) — audit finding M-5.
    assert.match(html, /<h3 id="ocrVendorName"[^>]*>Demo Cloud Computing Inc\. \(Sample\)<\/h3>/);
    assert.match(html, /<strong id="ocrTotal">\$757\.75<\/strong>/);

    // Restored Email & Outreach AI workspace with compliance safeguard
    assert.match(html, /id="outreachWorkspace"/);
    assert.match(html, /id="outreachComplianceCheck"/);
});

test("Service 01 & 02: Attachment empty-file guard and whitespace brief validation", async () => {
    const creditsJs = await readAsset("credits.js");
    const contentJs = await readAsset("content.js");

    assert.match(creditsJs, /if\s*\(!file\.size\)/);
    assert.match(contentJs, /const trimmedTopic = topicInput\.value\.trim\(\);\s*if\s*\(!trimmedTopic\)/);
});

test("Service 03: Document OCR binary upload, multi-currency symbols, and Gemini Vision inlineData", async () => {
    const ocrJs = await readAsset("ocr.js");
    const workerJs = await readAsset("worker.js");

    // Client-side fixes
    assert.doesNotMatch(ocrJs, /\[Uploaded Binary File:/);
    assert.match(ocrJs, /if\s*\(file\.size === 0\)/);
    assert.match(ocrJs, /function getCurrencySymbol\(/);
    assert.match(ocrJs, /PKR/);
    assert.match(ocrJs, /CA\$/);
    // r150: guest file-only path is now the explicit useFile/sign-in branch
    // (attach-only upload, no auto-extraction) instead of the old shape.
    assert.match(ocrJs, /const useFile = hasBinary && state\.inputSource !== 'text';/);
    assert.match(ocrJs, /Sign in to run Vision AI extraction/);

    // Worker Gemini Vision inlineData wiring & payload validation
    assert.match(workerJs, /inlineData:\s*parsed\.inlineFilePart/);
    assert.match(workerJs, /readRequestJson\(request,\s*5242880\)/);

    const invalidOcrReq = new Request("https://jevexaai.com/api/ocr/extract", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            requestId: "11111111-1111-4111-8111-111111111111",
            documentText: "",
            fileData: ""
        })
    });
    const res = await worker.fetch(invalidOcrReq, {}, {});
    // B-08: auth runs before body validation, so an unauthenticated OCR
    // request is rejected at the auth layer (503 here: no auth config in
    // this fixture; 401 with config), never 400 validation first.
    assert.ok([401, 503].includes(res.status), `expected auth-first rejection, got ${res.status}`);
});

test("Service 04: Social Assistant Threads/Facebook support and calendar empty-post validation", async () => {
    const socialJs = await readAsset("social.js");
    const workerJs = await readAsset("worker.js");

    // r150: platform copy branches live in shared social-copy.mjs;
    // worker and client both consume it via canonicalSocialPlatform.
    const socialCopy = await readAsset("social-copy.mjs");
    assert.match(socialCopy, /normPlatform === 'threads'/);
    assert.match(socialCopy, /normPlatform === 'facebook'/);
    assert.match(socialJs, /canonicalSocialPlatform/);
    assert.match(socialJs, /const content = postBodyEl \? postBodyEl\.value\.trim\(\) : '';/);
    assert.match(workerJs, /canonicalSocialPlatform/);
    assert.match(workerJs, /buildLocalSocialDraft/);
});

test("Service 05, 06, 07, 08: Fetch lock reset, Team PATCH/DELETE validation, Workflow logout key, Data row/export guards", async () => {
    const analyticsJs = await readAsset("analytics.js");
    const teamJs = await readAsset("team.js");
    const workflowsJs = await readAsset("workflows.js");
    const dataJs = await readAsset("data-mgmt.js");
    const workerJs = await readAsset("worker.js");

    // Service 05: finally resets isFetchingUrl & empty file rejected
    assert.match(analyticsJs, /finally\s*\{[\s\S]*?state\.isFetchingUrl\s*=\s*false;/);
    assert.match(analyticsJs, /if\s*\(file\.size === 0\)/);

    // Service 06: role/status/remove sync + worker PATCH validation
    assert.match(teamJs, /async function syncTeamMemberMutation/);
    assert.match(teamJs, /syncTeamMemberMutation\('PATCH'/);
    assert.match(teamJs, /syncTeamMemberMutation\('DELETE'/);
    assert.match(workerJs, /method === "PATCH"[\s\S]*?Member id or email is required/);

    // Service 07: r150 owner-scoped keys all swept on logout (incl. legacy)
    assert.match(workflowsJs, /const prefixes = \[RUNS_KEY, STATE_KEY, LIBRARY_KEY, SCHEDULE_KEY\]/);
    assert.match(workflowsJs, /localStorage\.removeItem\(`\$\{k\}:\$\{owner\}`\)/);
    assert.match(workflowsJs, /localStorage\.removeItem\(k\)/);

    // Service 08: header-only and empty export guards (r150 local-first)
    assert.match(dataJs, /Dataset has a header row but no data rows/);
    assert.match(dataJs, /async function ensureCurrentCleanedForExport\(/);
});

test("Service 09: CRM CSV guards and session cache sync", async () => {
    const crmJs = await readAsset("crm.js");

    assert.match(crmJs, /async function handleCsvImport\(file\)[\s\S]*?if\s*\(file\.size === 0\)/);
    assert.match(crmJs, /file\.size > 2 \* 1024 \* 1024/);
    assert.match(crmJs, /jevexa_crm_contacts_cache/);
});

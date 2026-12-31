import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const readAsset = (relPath) => readFile(new URL(`../${relPath}`, import.meta.url), "utf8");

// Execute the REAL pure helpers shipped in team.js (extracted between markers),
// not a re-implementation.
async function loadHelpers() {
  const src = await readAsset("team.js");
  const start = src.indexOf("// === TEAM PURE HELPERS START");
  const end = src.indexOf("// === TEAM PURE HELPERS END ===");
  assert.ok(start !== -1 && end > start, "team.js must keep the pure-helpers markers");
  const block = src.slice(src.indexOf("\n", start) + 1, end);
  return new Function(`${block}\nreturn TeamHelpers;`)();
}

test("email validation: strong, bounded, rejects audit counter-examples", async () => {
  const H = await loadHelpers();
  assert.equal(H.validateTeamEmail("alex@company.com").ok, true);
  assert.equal(H.validateTeamEmail("  Alex.Smith+tag@sub.company.co.uk ").email, "alex.smith+tag@sub.company.co.uk");
  for (const bad of ["a@..co", "a@b..com", "a@b_com.com", "a@company.com.", ".a@company.com",
    "a..b@company.com", "a@company", "a@company.c", "plainaddress", "a@@company.com",
    "a@-company.com", "a@company-.com", ""]) {
    assert.equal(H.validateTeamEmail(bad).ok, false, `must reject ${JSON.stringify(bad)}`);
  }
  const long = `${"a".repeat(65)}@company.com`;
  assert.equal(H.validateTeamEmail(long).ok, false, "local part > 64 rejected");
  const huge = `${"a".repeat(60)}@${"b".repeat(200)}.com`;
  assert.equal(H.validateTeamEmail(huge).error, "too_long", "total > 254 rejected as too_long");
});

test("plan labels: legacy starter/business never leak; seats unchanged", async () => {
  const H = await loadHelpers();
  assert.equal(H.planDisplayName("starter"), "Lite");
  assert.equal(H.planDisplayName("business"), "Max");
  assert.equal(H.planDisplayName("free"), "Free");
  assert.equal(H.planDisplayName("ultra"), "Ultra");
  assert.equal(H.planDisplayName(null), null);
  assert.equal(H.planDisplayName("mystery"), null);
  assert.deepEqual(
    ["free", "lite", "pro", "max", "ultra"].map((k) => H.PLAN_SEATS[k]),
    [3, 5, 15, 50, 250]
  );
  assert.equal(H.nextPlanName("free"), "Lite");
  assert.equal(H.nextPlanName("max"), "Ultra");
  assert.equal(H.nextPlanName("ultra"), null);
});

test("seat summary: unknown plan is unknown, never a fake FREE/3 fact", async () => {
  const H = await loadHelpers();
  const unknown = H.seatSummary([{ id: 1 }, { id: 2 }], null);
  assert.equal(unknown.known, false);
  assert.equal(unknown.total, null);
  assert.equal(unknown.full, false);
  const full = H.seatSummary([{}, {}, {}], 3);
  assert.deepEqual([full.used, full.total, full.open, full.full, full.percent], [3, 3, 0, true, 100]);
  const over = H.seatSummary(new Array(60).fill({}), 50); // downgrade over-cap
  assert.equal(over.open, 0);
  assert.equal(over.percent, 100);
});

test("sample banner state: signed-in real roster is never sample", async () => {
  const H = await loadHelpers();
  assert.equal(H.isSampleState("guest", []), true);
  assert.equal(H.isSampleState("user-123", [{ id: "srv1", email: "a@b.com" }]), false);
  assert.equal(H.isSampleState("user-123", []), false);
  assert.equal(H.isSampleState("user-123", [{ id: "mem_1", is_sample: true }]), true);
});

test("status transitions: Pending can never click into Active", async () => {
  const H = await loadHelpers();
  assert.equal(H.nextStatusAction("Pending Invite"), null);
  assert.equal(H.nextStatusAction("Active"), "Suspended");
  assert.equal(H.nextStatusAction("Suspended"), "Active");
  assert.equal(H.nextStatusAction(undefined), null);
});

test("last active: only server-verified activity is shown", async () => {
  const H = await loadHelpers();
  assert.equal(H.lastActiveLabel({ last_active_at: new Date().toISOString() }), "—");
  assert.equal(H.lastActiveLabel({ last_active_at: "2026-01-01T00:00:00Z", activity_verified: false }), "—");
  assert.equal(H.lastActiveLabel({}), "—");
  assert.equal(H.lastActiveLabel({ last_active_at: "not-a-date", activity_verified: true }), "—");
  assert.notEqual(H.lastActiveLabel({ last_active_at: "2026-01-01T00:00:00Z", activity_verified: true }), "—");
});

test("search/filter/sort/pagination over roster", async () => {
  const H = await loadHelpers();
  const members = [
    { name: "Zara", email: "zara@x.com", role: "Viewer", status: "Active" },
    { name: "Owner One", email: "owner@x.com", role: "Owner", status: "Active" },
    { name: "Ali", email: "ali@y.com", role: "Admin", status: "Pending Invite" },
    { name: "Mina", email: "mina@x.com", role: "Member", status: "Suspended" },
  ];
  assert.equal(H.filterMembers(members, { query: "x.com" }).length, 3);
  assert.equal(H.filterMembers(members, { role: "Admin" })[0].name, "Ali");
  assert.equal(H.filterMembers(members, { status: "Suspended" })[0].name, "Mina");
  assert.equal(H.filterMembers(members, { query: "nobody" }).length, 0);
  assert.equal(H.sortMembers(members, "name")[0].role, "Owner", "owner pinned first");
  assert.equal(H.sortMembers(members, "email")[0].email, "ali@y.com");
  const page = H.paginate(new Array(60).fill(0).map((_, i) => i), 99, 25);
  assert.deepEqual([page.page, page.totalPages, page.items.length], [3, 3, 10]);
  assert.equal(H.paginate([], 5, 25).page, 1);
});

test("CSV export: sample excluded, local marked, formula injection guarded", async () => {
  const H = await loadHelpers();
  const result = H.buildTeamCsv([
    { id: "mem_1", name: "Demo Owner", email: "owner.demo@example.com", role: "Owner", status: "Active", is_sample: true },
    { id: "srv1", name: "=HYPERLINK(evil)", email: "real@company.com", role: "Member", status: "Active", last_active_at: "2026-01-01T00:00:00Z" },
    { id: "mem_999", name: "Local One", email: "local@company.com", role: "Viewer", status: "Pending Invite", local_only: true },
  ], [
    { timestamp: "2026-01-01T00:00:00Z", action: "Sample thing", actor: "Demo", details: "x", status: "Sample" },
    { timestamp: "2026-01-02T00:00:00Z", action: "Role Changed", actor: "You (this device)", details: "y", status: "Local (unconfirmed)" },
  ]);
  assert.equal(result.exportedMembers, 2);
  assert.equal(result.excludedSample, 1);
  assert.equal(result.localMarked, 1);
  assert.equal(result.exportedLogs, 1);
  assert.ok(!result.csv.includes("owner.demo@example.com"), "sample row must not export");
  assert.ok(result.csv.includes("Local (unconfirmed)"));
  assert.ok(result.csv.includes("'=HYPERLINK"), "formula injection must be neutralised");
  assert.ok(!result.csv.includes("2026-01-01T00:00:00Z\",\"Server"), "unverified last-active must not export as fact");
});

test("team.js source: H1 banner wired, H2 colours gone, cache privacy, confirm", async () => {
  const src = await readAsset("team.js");
  assert.match(src, /getElementById\('teamDemoBanner'\)/, "H1: banner element must be toggled from JS");
  assert.match(src, /syncDemoBanner\(\)/);
  for (const colour of ["#f1f5f9", "#cbd5e1", "#94a3b8"]) {
    assert.ok(!src.includes(colour), `H2: hardcoded dark-theme colour ${colour} must be gone`);
  }
  assert.match(src, /clearAllTeamCaches/, "M1: scoped caches cleared on logout/switch");
  assert.match(src, /key\.startsWith\(MEMBERS_STORAGE_KEY\)/);
  assert.match(src, /await askConfirm\(\{\s*title: t\('team\.confirmRemoveTitle'/, "remove needs in-app confirmation");
  assert.match(src, /message: t\('team\.confirmRemove'/, "remove confirmation keeps its honesty copy");
  assert.match(src, /offerUndoRemove/, "undo path exists");
  assert.ok(!src.includes("linear-gradient"), "no decorative gradients");
  assert.ok(!/status === 'Active' \? 'Suspended' : 'Active'/.test(src), "pending must not toggle to Active");
});

test("invite link: only from server token/accept_path, email never claimed sent", async () => {
  const H = await loadHelpers();
  const token = "a".repeat(43);
  assert.equal(
    H.inviteLinkFromResponse({ invite: { accept_path: `/tools/team-admin?invite_token=${token}` }, email_sent: false }, "https://jevexaai.com"),
    `https://jevexaai.com/tools/team-admin?invite_token=${token}`
  );
  assert.equal(
    H.inviteLinkFromResponse({ invite: { token } }, "https://jevexaai.com/"),
    `https://jevexaai.com/tools/team-admin?invite_token=${token}`
  );
  assert.equal(H.inviteLinkFromResponse({ invite: null, invite_warning: "not configured" }, "https://jevexaai.com"), null);
  assert.equal(H.inviteLinkFromResponse({ invite: { token: "short" } }, "https://jevexaai.com"), null);
  assert.equal(H.inviteWarningFromResponse({ invite: null, invite_warning: "migration pending" }), "migration pending");
  assert.equal(H.inviteWarningFromResponse({ invite: { token } }), null);
});

test("invite token parsing + error messages are honest and bounded", async () => {
  const H = await loadHelpers();
  const token = "AbC_123-".repeat(6);
  assert.equal(H.parseInviteTokenFromUrl(`https://jevexaai.com/tools/team-admin?invite_token=${token}`), token);
  assert.equal(H.parseInviteTokenFromUrl("https://jevexaai.com/tools/team-admin?invite_token=short"), null);
  assert.equal(H.parseInviteTokenFromUrl("https://jevexaai.com/tools/team-admin"), null);
  assert.equal(H.parseInviteTokenFromUrl("not a url at all"), null);
  assert.match(H.inviteErrorMessage(410, "invite_expired"), /expired/);
  assert.match(H.inviteErrorMessage(409, "invite_not_pending"), /already been used or revoked/);
  assert.match(H.inviteErrorMessage(403, "invite_email_mismatch"), /invited email/);
  assert.match(H.inviteErrorMessage(404, "invite_invalid"), /invalid/);
});

test("team.js source: copy-link honesty, accept flow, token never logged/stored locally", async () => {
  const src = await readAsset("team.js");
  assert.match(src, /No invite email was sent — share this link yourself\. Link expires in 7 days, single use\./);
  assert.match(src, /\/api\/team\/invite\/\$\{action\}/, "accept/decline/revoke/resend endpoints wired");
  assert.match(src, /\/api\/team\/members\/import-legacy/, "legacy import wired");
  assert.match(src, /sessionStorage\.setItem\(INVITE_TOKEN_SESSION_KEY/, "token kept in sessionStorage across sign-in");
  assert.ok(!/localStorage\.setItem\([^)]*INVITE_TOKEN/.test(src), "token must never go to localStorage");
  assert.ok(!/console\.(log|warn|error)\([^)]*token/i.test(src), "token must never be logged");
  assert.match(src, /history\.replaceState/, "token stripped from URL");
  assert.match(src, /team-audit-load-more/, "audit pagination load-more wired");
  assert.match(src, /has_more/, "audit pagination uses server has_more");
  assert.ok(!src.includes("email was sent to"), "never claim invite email delivery");
});

test("team.js source: in-app confirm modal, zero native dialogs, logout dismisses", async () => {
  const src = await readAsset("team.js");
  assert.doesNotMatch(src, /\b(?:window\.)?(?:confirm|prompt|alert)\s*\(/, "no native dialogs");
  for (const key of ["team.confirmSuspend", "team.confirmRemove", "team.confirmRevokeInvite"]) {
    assert.ok(src.includes(`t('${key}'`), `${key} honesty copy preserved`);
  }
  assert.equal((src.match(/await askConfirm\(/g) || []).length, 3, "suspend/remove/revoke all await the modal");
  assert.match(src, /setAttribute\('role', 'dialog'\)/);
  assert.match(src, /setAttribute\('aria-modal', 'true'\)/);
  assert.match(src, /aria-labelledby', 'teamConfirmTitle'/);
  assert.match(src, /aria-describedby', 'teamConfirmMessage'/);
  assert.match(src, /e\.key === 'Escape'/, "Escape cancels");
  assert.match(src, /e\.target === overlay/, "backdrop click cancels");
  assert.match(src, /cancelBtn\.focus\(\)/, "Cancel focused first for destructive actions");
  assert.match(src, /function resetToGuestState\(\) \{\s*dismissConfirmModal\(\);/, "logout removes the modal");
  assert.match(src, /dismissConfirmModal\(\);\s*\/\/ Account switch/, "account switch removes the modal");
});

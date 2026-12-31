import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const readAsset = (relPath) => readFile(new URL(`../${relPath}`, import.meta.url), "utf8");

// DEF-01 (r160): team invites (migration #46) are NOT applied. Roster entries
// are not login accounts, Admin/Member/Viewer are role labels only, no invite
// email/link is sent, and only the signed-in owner accesses the workspace.
// Public copy must say exactly that. Dormant invite endpoints/code paths may
// remain, so banned-claim assertions are scoped to the specific public-copy
// claims below (which the dormant code does not contain).
const BANNED_CLAIMS = [
  /secure expiring/i,
  /secure copy-link/i,
  /enforced by the server/i,
  /roles enforced on the server/i,
  /server-enforced role/i,
  /enforce server-side Admin\/Member\/Viewer/i,
  /link their own account/i,
  /link their own JEVEXA account/i,
  /separate linked/i,
  /linked Admin\/Member\/Viewer accounts/i,
  /secure invite link to share yourself/i,
  /Each colleague keeps a separate account/i,
];

test("DEF-01: no stale invite/RBAC claims in team public copy surfaces", async () => {
  for (const file of ["worker.js", "index.html", "script.js", "team.js"]) {
    const src = await readAsset(file);
    for (const banned of BANNED_CLAIMS) {
      assert.doesNotMatch(src, banned, `${file} must not claim ${banned}`);
    }
  }
});

test("DEF-01: honest roster wording present on index, SEO, route meta and chatbot facts", async () => {
  const [html, worker, script] = await Promise.all([
    readAsset("index.html"),
    readAsset("worker.js"),
    readAsset("script.js"),
  ]);

  // index.html RBAC card
  assert.match(html, /Admin, Member and Viewer are role labels recorded on roster entries; they do not give anyone sign-in access to this workspace\./);
  assert.match(html, /Saving an entry records a pending roster seat — no invitation email or invite link is sent, and the entry is not a separate login account\./);

  // worker.js tools SEO + script.js route meta share the description
  const desc = /Manage your workspace roster, Admin\/Member\/Viewer role labels, plan seat limits and the activity history for your workspace\./;
  assert.match(worker, desc);
  assert.match(script, desc);
  assert.match(worker, /Record colleagues in a workspace roster with Admin\/Member\/Viewer role labels, respect tier seat allowances, and review paginated audit history\. Roster entries are not separate login accounts, and credits stay in the owner wallet\./);
  assert.match(worker, /Admin, Member, or Viewer role labels recorded on each roster entry; only the signed-in workspace owner can view or change the roster\./);
  assert.match(worker, /Add a colleague's email and role label to record a pending roster entry — no invitation email or invite link is sent, and the entry does not create a login account\./);

  // FAQs
  assert.match(worker, /Does adding a member invite them or give them access\?/);
  assert.match(worker, /No\. Adding a member only records a pending roster entry in your workspace\. No invitation email or invite link is sent, and the entry does not give anyone sign-in access\./);
  assert.match(worker, /Only the signed-in workspace owner\. Roster entries are directory records, not login accounts, and do not grant access to the workspace\./);
  assert.doesNotMatch(worker, /Does JEVEXA email the invitation\?/);

  // Seat numbers unchanged (Free 3 / Lite 5 / Pro 15 / Max 50 / Ultra 250)
  assert.match(worker, /Free 3, Lite 5, Pro 15, Max 50, and Ultra 250\. Roster entries are not separate login accounts/);
  assert.match(worker, /Enforced seat caps per tier, owner included \(Free: 3, Lite: 5, Pro: 15, Max: 50, Ultra: 250\)\./);

  // Chatbot fact + plan facts
  assert.match(worker, /Team Admin roster entries include the owner, are not separate login accounts, and the owner's credit wallet is never shared/);
  for (const n of [3, 5, 15, 50, 250]) {
    assert.match(worker, new RegExp(`, ${n} Team Admin roster entries\\.`));
  }
  assert.equal((worker.match(/roster entries, not login accounts; wallet not shared/g) || []).length, 2);
});

test("DEF-01: team.js hides Resend/Revoke on pending rows and uses honest hints", async () => {
  const team = await readAsset("team.js");
  // Buttons are not rendered (dormant handlers/endpoints may stay).
  assert.doesNotMatch(team, /<button[^>]*team-invite-resend-btn/);
  assert.doesNotMatch(team, /<button[^>]*team-invite-revoke-btn/);
  // Honest pending + legacy-import copy
  assert.match(team, /Pending roster entry\. No invitation has been sent\./);
  assert.doesNotMatch(team, /Waiting for this colleague to accept/);
  assert.match(team, /Imported \{imported\} legacy entries\{skipped\}\. They are pending roster entries now\./);
  assert.doesNotMatch(team, /use Resend to create an invite link/);
});

test("DEF-01: legacy import route is not shadowed by the members prefix route", async () => {
  const worker = await readAsset("worker.js");
  const exact = worker.indexOf('url.pathname === "/api/team/members/import-legacy"');
  const prefix = worker.indexOf('url.pathname.startsWith("/api/team/members/")');
  assert.ok(exact !== -1, "exact import-legacy route exists");
  assert.ok(prefix !== -1, "members prefix route exists");
  assert.ok(exact < prefix, "exact import-legacy must match before the /api/team/members/ prefix");
  assert.match(worker, /async function handleTeamLegacyImport\(/);
});

test("DEF-01: i18n dictionaries carry the new keys, not the stale ones", async () => {
  const files = [
    "i18n-roman-urdu.js", "i18n-urdu.js", "i18n-hindi.js", "i18n-es.js",
    "i18n-fr.js", "i18n-de.js", "i18n-ar.js",
  ];
  for (const file of files) {
    const src = await readAsset(file);
    assert.match(src, /Admin, Member and Viewer are role labels recorded on roster entries/, `${file} new RBAC key`);
    assert.match(src, /"Pending roster entry\. No invitation has been sent\.":/, `${file} new pending hint key`);
    assert.match(src, /"Imported \{imported\} legacy entries\{skipped\}\. They are pending roster entries now\.":/, `${file} new legacy key`);
    assert.doesNotMatch(src, /organize colleagues and their workspace access/, `${file} stale RBAC key`);
    assert.doesNotMatch(src, /"Waiting for this colleague to accept/, `${file} stale pending hint key`);
    assert.doesNotMatch(src, /use Resend to create an invite link/, `${file} stale legacy key`);
  }
});

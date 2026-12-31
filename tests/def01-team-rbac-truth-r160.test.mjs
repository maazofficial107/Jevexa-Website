import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const readAsset = (relPath) => readFile(new URL(`../${relPath}`, import.meta.url), "utf8");

// DEF-01 INVERTED (r164): migration #46 is applied — Team Admin invites are
// real. Members join by copy-link (no email sent), link their own account,
// and Admin/Member/Viewer roles are enforced on the server in Team Admin.
// The r160 "roster-only / role labels" copy is now the banned stale claim.
// Ultra keeps its qualifier: 250 roster entries, not 250 login accounts.
const BANNED_CLAIMS = [
  /role labels recorded/i,
  /Admin\/Member\/Viewer role labels/i,
  /not separate login accounts/i,
  /not login accounts/i,
  /no invitation email or invite link is sent/i,
  /directory roles/i,
  /directory records/i,
  /Pending roster entry/i,
  /pending roster seat/i,
  /does not give anyone sign-in access/i,
  /only the signed-in workspace owner can view or change the roster/i,
  /Does adding a member invite them or give them access\?/i,
];

const PUBLIC_COPY_FILES = [
  "worker.js", "index.html", "script.js", "team.js", "pricing.html",
  "checkout.js", "checkout.html", "support.js", "support-knowledge.mjs",
  "about.html", "terms.html", "media-kit.html",
];

test("DEF-01 r164: no stale roster-only claims in team public copy surfaces", async () => {
  for (const file of PUBLIC_COPY_FILES) {
    const src = await readAsset(file);
    for (const banned of BANNED_CLAIMS) {
      assert.doesNotMatch(src, banned, `${file} must not claim ${banned}`);
    }
  }
});

test("DEF-01 r164: copy-link / no-email / enforced-roles wording present on index, SEO, route meta and chatbot facts", async () => {
  const [html, worker, script] = await Promise.all([
    readAsset("index.html"),
    readAsset("worker.js"),
    readAsset("script.js"),
  ]);

  // index.html RBAC card + invite surfaces
  assert.match(html, /Invite members by copy-link — no email is sent, so share the 7-day, single-use link yourself\. An accepted member links their own account, and Admin, Member and Viewer roles are enforced on the server in Team Admin/);
  assert.match(html, /Invite members by copy-link \(no email sent\) with enforced Admin\/Member\/Viewer roles; credits stay in the owner wallet\./);
  assert.match(html, /No email is sent — you'll get a copy-link to share yourself\./);
  // Ultra qualifier kept, other tiers are team seats
  assert.match(html, /Team seats by plan \(owner included\): Free \(3\), Lite \(5\), Pro \(15\), Max \(50\); Ultra \(250 roster entries, not 250 login accounts\)\./);
  assert.match(html, /Members join by copy-link invite \(no email sent\) with their own account; credits stay in the owner wallet\. Ultra's 250 are roster entries, not 250 login accounts\./);

  // Workspace switcher present in the page (rendered/shown by team.js)
  assert.match(html, /id="teamWorkspaceSwitcher"/);
  assert.match(html, /id="teamWorkspaceSelect"/);

  // worker.js tools SEO + script.js route meta share the description/title
  assert.match(worker, /title: "Team Admin & Roles \| JEVEXA"/);
  assert.match(script, /'\/tools\/team-admin': \{ title: 'Team Admin & Roles \| JEVEXA'/);
  const desc = /Invite members by copy-link \(no email sent\) with enforced Admin\/Member\/Viewer roles, plan seat limits and audit logs for your workspace\./;
  assert.match(worker, desc);
  assert.match(script, desc);
  assert.match(worker, /Invite colleagues by copy-link — no email is sent, you share the link yourself \(7-day, single-use\)\. Accepted members link their own account with an enforced Admin, Member or Viewer role in Team Admin/);
  assert.match(worker, /Admin, Member and Viewer roles are enforced on the server for Team Admin: the owner and Admins manage members, Members can read the team list and audit log, and Viewers are read-only\./);
  assert.match(worker, /Add a colleague's email and role to create a copy-link invite — no email is sent, so share the link yourself; it expires in 7 days and is single-use\./);
  assert.match(worker, /Your colleague accepts with their own account to link it to your workspace/);

  // FAQs
  assert.match(worker, /Does JEVEXA email the invitation\?/);
  assert.match(worker, /No\. JEVEXA creates a copy-link invite and you share it yourself — no email is sent\. The link expires in 7 days, is single-use, and your colleague accepts with their own account\./);
  assert.match(worker, /Role-based access is enforced on the server in Team Admin: the owner and Admins can manage members, Members can read the team list and audit log, and Viewers are read-only\./);

  // Seat numbers unchanged (Free 3 / Lite 5 / Pro 15 / Max 50 / Ultra 250 roster entries)
  assert.match(worker, /Team seats, owner included, scale by plan: Free 3, Lite 5, Pro 15 and Max 50; Ultra includes 250 roster entries \(not 250 login accounts\)\./);
  assert.match(worker, /Enforced seat caps per tier, owner included \(Free: 3, Lite: 5, Pro: 15, Max: 50; Ultra: 250 roster entries, not 250 login accounts\)\./);

  // Chatbot plan facts: team seats (Ultra roster qualifier)
  assert.match(worker, /team seats include the owner, Ultra's 250 are roster entries \(not 250 login accounts\), and the owner's credit wallet is never shared/);
  for (const n of [3, 5, 15, 50]) {
    assert.match(worker, new RegExp(`${n} team seats \\(owner included\\)`));
  }
  assert.match(worker, /250 roster entries \(not 250 login accounts; credits stay in the owner wallet\)/);
});

test("DEF-01 r164: team.js renders Resend/Revoke on pending rows, switcher, honest hints", async () => {
  const team = await readAsset("team.js");
  // Buttons ARE rendered for pending members.
  assert.match(team, /<button[^>]*team-invite-resend-btn/);
  assert.match(team, /<button[^>]*team-invite-revoke-btn/);
  // Workspace switcher wiring + workspaces endpoint
  assert.match(team, /teamWorkspaceSwitcher/);
  assert.match(team, /\/api\/team\/workspaces/);
  // Honest pending + legacy-import copy (copy-link, no email)
  assert.match(team, /Waiting for this colleague to accept\. Copy-link invite — no email was sent\./);
  assert.match(team, /Imported \{imported\} legacy entries\{skipped\}\. They are pending members now — use Resend to create an invite link for each\./);
  assert.match(team, /No invite email was sent — share this link yourself\. Link expires in 7 days, single use\./);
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

test("DEF-01 r164: i18n dictionaries carry the new keys, not the stale ones", async () => {
  const files = [
    "i18n-roman-urdu.js", "i18n-urdu.js", "i18n-hindi.js", "i18n-es.js",
    "i18n-fr.js", "i18n-de.js", "i18n-ar.js",
  ];
  for (const file of files) {
    const src = await readAsset(file);
    assert.match(src, /"Invite members by copy-link — no email is sent, so share the 7-day, single-use link yourself\. An accepted member links their own account, and Admin, Member and Viewer roles are enforced on the server in Team Admin:/, `${file} new RBAC key`);
    assert.match(src, /"Waiting for this colleague to accept\. Copy-link invite — no email was sent\.":/, `${file} new pending hint key`);
    assert.match(src, /"Imported \{imported\} legacy entries\{skipped\}\. They are pending members now — use Resend to create an invite link for each\.":/, `${file} new legacy key`);
    assert.doesNotMatch(src, /role labels recorded on roster entries/, `${file} stale RBAC key`);
    assert.doesNotMatch(src, /"Pending roster entry\. No invitation has been sent\.":/, `${file} stale pending hint key`);
    assert.doesNotMatch(src, /They are pending roster entries now/, `${file} stale legacy key`);
  }
});

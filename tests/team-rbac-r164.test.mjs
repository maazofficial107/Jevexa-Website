import test from "node:test";
import assert from "node:assert/strict";
import worker, { hashTeamInviteToken } from "../worker.js";

// r164 (migration #46): real Team Admin invites/RBAC behavioral tests.
// Harness pattern follows tests/worker-analytics-team-flagship-20261231:
// global fetch is stubbed as Supabase Auth + PostgREST over in-memory rows,
// and requests go through the real worker.fetch router.

const env = {
  SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_unit-test-fixture",
  SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture",
  JEVEXA_ENVIRONMENT: "production"
};
const OWNER = "11111111-1111-4111-8111-111111111111";
const ADMIN = "22222222-2222-4222-8222-222222222222";
const MEMBER = "33333333-3333-4333-8333-333333333333";
const VIEWER = "44444444-4444-4444-8444-444444444444";
const STRANGER = "66666666-6666-4666-8666-666666666666";
const OTHER_OWNER = "77777777-7777-4777-8777-777777777777";
let n = 0;
const nextUuid = () => `55555555-5555-4555-8555-${String(++n).padStart(12, "0")}`;

function harness(opts = {}) {
  const users = {
    "owner-token": { id: OWNER, email: "owner@company.com", email_confirmed_at: "2026-01-01T00:00:00Z", user_metadata: {}, app_metadata: {} },
    "admin-token": { id: ADMIN, email: "admin@partner.io", email_confirmed_at: "2026-01-01T00:00:00Z", user_metadata: {}, app_metadata: {} },
    "member-token": { id: MEMBER, email: "mem@partner.io", email_confirmed_at: "2026-01-01T00:00:00Z", user_metadata: {}, app_metadata: {} },
    "viewer-token": { id: VIEWER, email: "vera@partner.io", email_confirmed_at: "2026-01-01T00:00:00Z", user_metadata: {}, app_metadata: {} },
    "stranger-token": { id: STRANGER, email: "sam@elsewhere.io", email_confirmed_at: "2026-01-01T00:00:00Z", user_metadata: {}, app_metadata: {} },
    "other-token": { id: OTHER_OWNER, email: "other@company.com", email_confirmed_at: "2026-01-01T00:00:00Z", user_metadata: {}, app_metadata: {} }
  };
  const members = [], invites = [], audit = [], calls = [];
  const orig = globalThis.fetch;
  const matches = (row, url, keys) => keys.every(k => {
    const raw = url.searchParams.get(k);
    if (!raw) return true;
    if (raw.startsWith("eq.")) return String(row[k] ?? "") === decodeURIComponent(raw.slice(3));
    if (raw.startsWith("in.(")) return raw.slice(4, -1).split(",").includes(String(row[k]));
    return true;
  });
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(input); const method = options.method || "GET";
    calls.push({ url: url.toString(), method });
    if (url.pathname === "/auth/v1/user") {
      const t = (options.headers?.get?.("Authorization") || "").replace("Bearer ", "");
      return users[t] ? Response.json(users[t]) : Response.json({}, { status: 401 });
    }
    if (url.pathname.startsWith("/auth/v1/admin/users/")) return Response.json({}, { status: 404 });
    if (url.pathname === "/rest/v1/profiles") {
      const rows = [
        { id: OWNER, email: "owner@company.com" },
        { id: OTHER_OWNER, email: "other@company.com" }
      ].filter(r => matches(r, url, ["id"]));
      return Response.json(rows);
    }
    if (url.pathname === "/rest/v1/user_credits") return Response.json([{ plan: opts.plan || "pro", balance: 100 }]);
    if (url.pathname.startsWith("/rest/v1/rpc/")) return Response.json({ allowed: true, used: 0, count: 1, remaining: 99, ok: true });
    if (url.pathname === "/rest/v1/team_members") {
      const keys = ["workspace_user_id", "email", "id", "linked_user_id", "status"];
      if (method === "GET") return Response.json(members.filter(r => matches(r, url, keys)));
      if (method === "POST") {
        const body = JSON.parse(options.body || "{}");
        if (members.some(m => m.workspace_user_id === body.workspace_user_id && m.email === body.email))
          return Response.json({ code: "23505" }, { status: 409 });
        const row = { id: nextUuid(), created_at: new Date().toISOString(), ...body };
        members.push(row); return Response.json([row], { status: 201 });
      }
      if (method === "PATCH") {
        if (opts.failMemberPatch) return Response.json({ message: "down" }, { status: 500 });
        const patch = JSON.parse(options.body || "{}");
        const targets = members.filter(r => matches(r, url, keys));
        targets.forEach(r => Object.assign(r, patch));
        return Response.json(targets);
      }
      if (method === "DELETE") {
        if (opts.failMemberDelete) return Response.json({ message: "down" }, { status: 500 });
        const targets = members.filter(r => matches(r, url, keys));
        targets.forEach(r => members.splice(members.indexOf(r), 1));
        return Response.json(targets);
      }
    }
    if (url.pathname === "/rest/v1/team_invites") {
      const keys = ["workspace_user_id", "email", "id", "token_hash", "status"];
      if (method === "GET") return Response.json(invites.filter(r => matches(r, url, keys)));
      if (method === "POST") {
        const body = JSON.parse(options.body || "{}");
        const row = { id: nextUuid(), created_at: new Date().toISOString(), ...body };
        invites.push(row); return Response.json([row], { status: 201 });
      }
      if (method === "PATCH") {
        const patch = JSON.parse(options.body || "{}");
        const targets = invites.filter(r => matches(r, url, keys));
        targets.forEach(r => Object.assign(r, patch));
        return Response.json(targets);
      }
    }
    if (url.pathname === "/rest/v1/team_audit_logs") {
      if (method === "POST") {
        if (opts.auditFails) return Response.json({ message: "down" }, { status: 500 });
        audit.unshift({ id: nextUuid(), created_at: new Date().toISOString(), ...JSON.parse(options.body || "{}") });
        return new Response(null, { status: 201 });
      }
      if (method === "GET") return Response.json(audit.filter(r => matches(r, url, ["workspace_user_id"])));
    }
    return new Response("Not Found", { status: 404 });
  };
  const call = (path, { method = "GET", token = "owner-token", body } = {}) =>
    worker.fetch(new Request(`https://jevexaai.com${path}`, {
      method,
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    }), env);
  const seedLinked = (role, { id, email, workspace = OWNER, status = "Active" }) => {
    const row = { id: nextUuid(), workspace_user_id: workspace, name: role, email, role, status, linked_user_id: id, activity_verified: false, last_active_at: null };
    members.push(row); return row;
  };
  const seedAdmin = () => seedLinked("Admin", { id: ADMIN, email: "admin@partner.io" });
  const seedMember = () => seedLinked("Member", { id: MEMBER, email: "mem@partner.io" });
  const seedViewer = () => seedLinked("Viewer", { id: VIEWER, email: "vera@partner.io" });
  return { call, members, invites, audit, calls, seedLinked, seedAdmin, seedMember, seedViewer, restore: () => { globalThis.fetch = orig; } };
}

test("r164 workspaces: own + linked with owner email; stranger own only; 401 signed out", async () => {
  const h = harness(); try {
    h.seedAdmin();
    const res = await h.call("/api/team/workspaces", { token: "admin-token" });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.workspaces.length, 2);
    assert.equal(data.workspaces[0].is_own, true);
    assert.equal(data.workspaces[0].workspace_user_id, ADMIN);
    assert.equal(data.workspaces[1].workspace_user_id, OWNER);
    assert.equal(data.workspaces[1].role, "Admin");
    assert.equal(data.workspaces[1].owner_email, "owner@company.com");
    const own = await (await h.call("/api/team/workspaces", { token: "stranger-token" })).json();
    assert.equal(own.workspaces.length, 1);
    assert.equal(own.workspaces[0].is_own, true);
    assert.equal((await h.call("/api/team/workspaces", { token: null })).status, 401);
    assert.equal((await h.call("/api/team/members", { token: null })).status, 401);
  } finally { h.restore(); }
});

test("r164 Admin matrix: read/audit/invite/manage allowed; Admin-grant and Admin-manage denied", async () => {
  const h = harness(); try {
    h.seedAdmin(); h.seedMember();
    const ws = `workspace_user_id=${OWNER}`;
    assert.equal((await h.call(`/api/team/members?${ws}`, { token: "admin-token" })).status, 200, "Admin reads members");
    assert.equal((await h.call(`/api/team/audit?${ws}`, { token: "admin-token" })).status, 200, "Admin reads audit");
    // Invite a Member: allowed, copy-link, no email claimed
    let res = await h.call("/api/team/invite", { method: "POST", token: "admin-token", body: { email: "new@partner.io", role: "Member", workspace_user_id: OWNER } });
    assert.equal(res.status, 200, "Admin invites Member");
    const invited = await res.json();
    assert.equal(invited.email_sent, false);
    assert.equal(invited.delivery, "copy_link");
    assert.ok(invited.invite.accept_path.includes("invite_token="));
    assert.ok(invited.member.invited_at, "invited_at stamped");
    // Invite an Admin: denied (Owner only)
    res = await h.call("/api/team/invite", { method: "POST", token: "admin-token", body: { email: "boss@partner.io", role: "Admin", workspace_user_id: OWNER } });
    assert.equal(res.status, 403, "Admin cannot invite Admin");
    // Manage a Member (suspend): allowed
    res = await h.call(`/api/team/members?${ws}`, { method: "PATCH", token: "admin-token", body: { email: "mem@partner.io", status: "Suspended" } });
    assert.equal(res.status, 200, "Admin suspends Member");
    // Promote Member to Admin: denied
    res = await h.call(`/api/team/members?${ws}`, { method: "PATCH", token: "admin-token", body: { email: "mem@partner.io", role: "Admin" } });
    assert.equal(res.status, 403, "Admin cannot promote to Admin");
    // Modify/remove an Admin row (self): denied
    res = await h.call(`/api/team/members?${ws}`, { method: "PATCH", token: "admin-token", body: { email: "admin@partner.io", status: "Suspended" } });
    assert.equal(res.status, 403, "Admin cannot modify an Admin");
    res = await h.call(`/api/team/members?${ws}&email=admin@partner.io`, { method: "DELETE", token: "admin-token" });
    assert.equal(res.status, 403, "Admin cannot remove an Admin");
    // Revoke/resend a pending Member invite: allowed
    res = await h.call("/api/team/invite/revoke", { method: "POST", token: "admin-token", body: { email: "new@partner.io", workspace_user_id: OWNER } });
    assert.equal(res.status, 200, "Admin revokes pending invite");
    assert.equal(h.invites.find(i => i.email === "new@partner.io").status, "revoked");
  } finally { h.restore(); }
});

test("r164 Member matrix: read+audit allowed; invite/manage/revoke denied", async () => {
  const h = harness(); try {
    h.seedMember(); h.seedViewer();
    const ws = `workspace_user_id=${OWNER}`;
    assert.equal((await h.call(`/api/team/members?${ws}`, { token: "member-token" })).status, 200, "Member reads members");
    assert.equal((await h.call(`/api/team/audit?${ws}`, { token: "member-token" })).status, 200, "Member reads audit");
    let res = await h.call("/api/team/invite", { method: "POST", token: "member-token", body: { email: "new@partner.io", role: "Viewer", workspace_user_id: OWNER } });
    assert.equal(res.status, 403, "Member cannot invite");
    res = await h.call(`/api/team/members?${ws}`, { method: "PATCH", token: "member-token", body: { email: "vera@partner.io", status: "Suspended" } });
    assert.equal(res.status, 403, "Member cannot modify members");
    res = await h.call(`/api/team/members?${ws}&email=vera@partner.io`, { method: "DELETE", token: "member-token" });
    assert.equal(res.status, 403, "Member cannot remove members");
    res = await h.call("/api/team/invite/revoke", { method: "POST", token: "member-token", body: { email: "vera@partner.io", workspace_user_id: OWNER } });
    assert.equal(res.status, 403, "Member cannot revoke invites");
    res = await h.call("/api/team/invite/resend", { method: "POST", token: "member-token", body: { email: "vera@partner.io", workspace_user_id: OWNER } });
    assert.equal(res.status, 403, "Member cannot resend invites");
    assert.equal(h.members.find(m => m.email === "vera@partner.io").status, "Active", "no mutation happened");
  } finally { h.restore(); }
});

test("r164 Viewer matrix: read-only — members allowed; audit/invite/manage/revoke denied", async () => {
  const h = harness(); try {
    h.seedViewer(); h.seedMember();
    const ws = `workspace_user_id=${OWNER}`;
    assert.equal((await h.call(`/api/team/members?${ws}`, { token: "viewer-token" })).status, 200, "Viewer reads members");
    assert.equal((await h.call(`/api/team/audit?${ws}`, { token: "viewer-token" })).status, 403, "Viewer cannot read audit");
    let res = await h.call("/api/team/invite", { method: "POST", token: "viewer-token", body: { email: "new@partner.io", role: "Viewer", workspace_user_id: OWNER } });
    assert.equal(res.status, 403, "Viewer cannot invite");
    res = await h.call(`/api/team/members?${ws}`, { method: "PATCH", token: "viewer-token", body: { email: "mem@partner.io", status: "Suspended" } });
    assert.equal(res.status, 403, "Viewer cannot modify members");
    res = await h.call(`/api/team/members?${ws}&email=mem@partner.io`, { method: "DELETE", token: "viewer-token" });
    assert.equal(res.status, 403, "Viewer cannot remove members");
    res = await h.call("/api/team/invite/revoke", { method: "POST", token: "viewer-token", body: { email: "mem@partner.io", workspace_user_id: OWNER } });
    assert.equal(res.status, 403, "Viewer cannot revoke invites");
  } finally { h.restore(); }
});

test("r164 stranger: no access to another workspace on any team endpoint (403)", async () => {
  const h = harness(); try {
    h.seedAdmin();
    const ws = `workspace_user_id=${OWNER}`;
    assert.equal((await h.call(`/api/team/members?${ws}`, { token: "stranger-token" })).status, 403);
    assert.equal((await h.call(`/api/team/audit?${ws}`, { token: "stranger-token" })).status, 403);
    let res = await h.call("/api/team/invite", { method: "POST", token: "stranger-token", body: { email: "new@partner.io", role: "Member", workspace_user_id: OWNER } });
    assert.equal(res.status, 403);
    res = await h.call(`/api/team/members?${ws}`, { method: "PATCH", token: "stranger-token", body: { email: "admin@partner.io", status: "Suspended" } });
    assert.equal(res.status, 403);
    res = await h.call("/api/team/invite/revoke", { method: "POST", token: "stranger-token", body: { email: "admin@partner.io", workspace_user_id: OWNER } });
    assert.equal(res.status, 403);
    // Suspended linked member loses access too
    h.members[0].status = "Suspended";
    assert.equal((await h.call(`/api/team/members?${ws}`, { token: "admin-token" })).status, 403, "suspended Admin denied");
  } finally { h.restore(); }
});

test("r164 cross-workspace isolation: lists and access never leak across workspaces", async () => {
  const h = harness(); try {
    h.seedAdmin(); // Admin in OWNER workspace
    h.seedLinked("Member", { id: MEMBER, email: "mem@partner.io", workspace: OTHER_OWNER });
    // Owner list contains only own-workspace rows
    let data = await (await h.call("/api/team/members")).json();
    const emails = data.members.map(m => m.email);
    assert.ok(emails.includes("admin@partner.io"));
    assert.ok(!emails.includes("mem@partner.io"), "other workspace member not listed");
    assert.ok(!emails.includes("other@company.com"));
    // Admin of OWNER has no rights in OTHER_OWNER's workspace
    assert.equal((await h.call(`/api/team/members?workspace_user_id=${OTHER_OWNER}`, { token: "admin-token" })).status, 403);
    let res = await h.call("/api/team/invite", { method: "POST", token: "admin-token", body: { email: "x@partner.io", role: "Member", workspace_user_id: OTHER_OWNER } });
    assert.equal(res.status, 403);
    // Member of OTHER_OWNER cannot read OWNER workspace
    assert.equal((await h.call(`/api/team/members?workspace_user_id=${OWNER}`, { token: "member-token" })).status, 403);
    // Workspaces list for Member shows own + OTHER_OWNER only, never OWNER
    data = await (await h.call("/api/team/workspaces", { token: "member-token" })).json();
    assert.deepEqual(data.workspaces.map(w => w.workspace_user_id).sort(), [MEMBER, OTHER_OWNER].sort());
  } finally { h.restore(); }
});

test("r164 expired invite: accept returns 410 invite_expired and links nothing", async () => {
  const h = harness(); try {
    const inv = await (await h.call("/api/team/invite", { method: "POST", body: { email: "mem@partner.io", role: "Member" } })).json();
    h.invites[0].expires_at = new Date(Date.now() - 60_000).toISOString();
    const res = await h.call("/api/team/invite/accept", { method: "POST", token: "member-token", body: { token: inv.invite.token } });
    assert.equal(res.status, 410);
    assert.equal((await res.json()).code, "invite_expired");
    const row = h.members.find(m => m.email === "mem@partner.io");
    assert.equal(row.status, "Pending Invite");
    assert.ok(!row.linked_user_id, "expired accept must not link the account");
  } finally { h.restore(); }
});

test("r164 reused invite: second accept of a consumed link returns 409", async () => {
  const h = harness(); try {
    const inv = await (await h.call("/api/team/invite", { method: "POST", body: { email: "mem@partner.io", role: "Member" } })).json();
    let res = await h.call("/api/team/invite/accept", { method: "POST", token: "member-token", body: { token: inv.invite.token } });
    assert.equal(res.status, 200, "first accept links own account");
    const data = await res.json();
    assert.equal(data.actor_role, "Member");
    assert.equal(h.members.find(m => m.email === "mem@partner.io").linked_user_id, MEMBER);
    res = await h.call("/api/team/invite/accept", { method: "POST", token: "member-token", body: { token: inv.invite.token } });
    assert.equal(res.status, 409, "single-use: reuse rejected");
    assert.equal((await res.json()).code, "invite_not_pending");
    // Wrong-email account cannot accept someone else's invite either
    const inv2 = await (await h.call("/api/team/invite", { method: "POST", body: { email: "vera@partner.io", role: "Viewer" } })).json();
    res = await h.call("/api/team/invite/accept", { method: "POST", token: "stranger-token", body: { token: inv2.invite.token } });
    assert.equal(res.status, 403);
    assert.equal((await res.json()).code, "invite_email_mismatch");
  } finally { h.restore(); }
});

test("r164 seat cap: Free plan (3 seats, owner included) blocks the invite past the cap", async () => {
  const h = harness({ plan: "free" }); try {
    let res = await h.call("/api/team/invite", { method: "POST", body: { email: "a@partner.io", role: "Member" } });
    assert.equal(res.status, 200, "seat 2 of 3");
    res = await h.call("/api/team/invite", { method: "POST", body: { email: "b@partner.io", role: "Member" } });
    assert.equal(res.status, 200, "seat 3 of 3");
    res = await h.call("/api/team/invite", { method: "POST", body: { email: "c@partner.io", role: "Member" } });
    assert.equal(res.status, 402, "past cap blocked");
    assert.equal((await res.json()).code, "seat_limit_reached");
    assert.equal(h.members.length, 2, "no row created past the cap");
    assert.equal(h.invites.length, 2);
  } finally { h.restore(); }
});

test("r164 resend backfill, revoke no-op, owner/self invite block, invited_at", async () => {
  const h = harness(); try {
    h.seedAdmin();
    // Admin inviting owner email + self
    let res = await h.call("/api/team/invite", { method: "POST", token: "admin-token", body: { email: "owner@company.com", role: "Member", workspace_user_id: OWNER } });
    assert.equal(res.status, 409, "admin cannot invite owner");
    res = await h.call("/api/team/invite", { method: "POST", token: "admin-token", body: { email: "admin@partner.io", role: "Member", workspace_user_id: OWNER } });
    assert.equal(res.status, 409, "self invite blocked");
    res = await h.call("/api/team/invite", { method: "POST", body: { email: "owner@company.com", role: "Member" } });
    assert.equal(res.status, 409, "owner self invite blocked");
    // Pending member with NO invite row (legacy/backfill case)
    h.members.push({ id: nextUuid(), workspace_user_id: OWNER, name: "Pend", email: "pend@partner.io", role: "Viewer", status: "Pending Invite" });
    res = await h.call("/api/team/invite/revoke", { method: "POST", body: { email: "pend@partner.io" } });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).revoked, false, "revoke with no invite row is an honest no-op");
    res = await h.call("/api/team/invite/resend", { method: "POST", body: { email: "pend@partner.io" } });
    assert.equal(res.status, 200, "backfill resend creates the missing invite");
    const data = await res.json();
    assert.ok(data.invite.accept_path.includes("invite_token="));
    assert.equal(h.invites.length, 1);
    assert.equal(h.invites[0].role, "Viewer");
    assert.ok(h.members.find(m => m.email === "pend@partner.io").invited_at, "invited_at stamped on resend");
    // Admin cannot resend an Admin pending (member-row guard even if invite role lower)
    h.members.push({ id: nextUuid(), workspace_user_id: OWNER, name: "PA", email: "pa@partner.io", role: "Admin", status: "Pending Invite" });
    h.invites.push({ id: nextUuid(), workspace_user_id: OWNER, member_id: null, email: "pa@partner.io", role: "Member", status: "pending", token_hash: "x".repeat(64), expires_at: new Date(Date.now() + 86400000).toISOString() });
    res = await h.call("/api/team/invite/resend", { method: "POST", token: "admin-token", body: { email: "pa@partner.io", workspace_user_id: OWNER } });
    assert.equal(res.status, 403, "member-row Admin guard");
  } finally { h.restore(); }
});

test("r164 pending suspend 409; role change syncs invite; accept uses member role", async () => {
  const h = harness(); try {
    const inv = await (await h.call("/api/team/invite", { method: "POST", body: { email: "mem@partner.io", role: "Viewer" } })).json();
    let res = await h.call("/api/team/members", { method: "PATCH", body: { email: "mem@partner.io", status: "Suspended" } });
    assert.equal(res.status, 409, "pending member cannot be suspended");
    assert.equal((await res.json()).code, "pending_invite_status_locked");
    assert.equal(h.members[0].status, "Pending Invite", "status unchanged");
    res = await h.call("/api/team/members", { method: "PATCH", body: { email: "mem@partner.io", role: "Member" } });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).invite_role_synced, true);
    assert.equal(h.invites[0].role, "Member", "invite role synced");
    // Desync invite back; accept must use the member row role
    h.invites[0].role = "Viewer";
    res = await h.call("/api/team/invite/accept", { method: "POST", token: "member-token", body: { token: inv.invite.token } });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.actor_role, "Member");
    assert.equal(data.member.role, "Member");
  } finally { h.restore(); }
});

test("r164 decline delete failure: 503, no audit, invite restored", async () => {
  const h = harness({ failMemberDelete: true }); try {
    const inv = await (await h.call("/api/team/invite", { method: "POST", body: { email: "mem@partner.io", role: "Member" } })).json();
    const auditBefore = h.audit.length;
    const res = await h.call("/api/team/invite/decline", { method: "POST", token: "member-token", body: { token: inv.invite.token } });
    assert.equal(res.status, 503);
    assert.equal((await res.json()).invite_restored, true);
    assert.equal(h.invites[0].status, "pending");
    assert.equal(h.audit.length, auditBefore, "no false decline audit");
    assert.equal(h.members.length, 1);
  } finally { h.restore(); }
});

test("r164 audit failure returns copy-link; accept update failure restores invite", async () => {
  const h = harness({ auditFails: true }); try {
    const res = await h.call("/api/team/invite", { method: "POST", body: { email: "mem@partner.io", role: "Member" } });
    assert.equal(res.status, 503);
    const data = await res.json();
    assert.equal(data.code, "audit_write_failed");
    assert.ok(data.accept_path?.includes("invite_token="), "accept_path preserved");
    assert.ok(data.invite.token);
    assert.ok(data.member.id);
  } finally { h.restore(); }

  const h2 = harness({ failMemberPatch: true }); try {
    const token = "A".repeat(43);
    h2.members.push({ id: nextUuid(), workspace_user_id: OWNER, name: "M", email: "mem@partner.io", role: "Member", status: "Pending Invite" });
    h2.invites.push({ id: nextUuid(), workspace_user_id: OWNER, member_id: h2.members[0].id, email: "mem@partner.io", role: "Member", status: "pending", token_hash: await hashTeamInviteToken(token), expires_at: new Date(Date.now() + 86400000).toISOString() });
    const res = await h2.call("/api/team/invite/accept", { method: "POST", token: "member-token", body: { token } });
    assert.equal(res.status, 503);
    assert.equal((await res.json()).invite_restored, true);
    assert.equal(h2.invites[0].status, "pending", "link retryable");
  } finally { h2.restore(); }
});

test("r164 last_active touch on linked members GET + OPTIONS map", async () => {
  const h = harness(); try {
    h.seedAdmin();
    const res = await h.call(`/api/team/members?workspace_user_id=${OWNER}`, { token: "admin-token" });
    assert.equal(res.status, 200);
    const row = h.members.find(m => m.linked_user_id === ADMIN);
    assert.ok(row.last_active_at, "last_active_at updated");
    assert.equal(row.activity_verified, true);
    for (const path of ["/api/team/workspaces", "/api/team/invite/resend", "/api/team/invite/revoke", "/api/team/invite/accept", "/api/team/members/import-legacy"]) {
      const opt = await h.call(path, { method: "OPTIONS", token: null });
      assert.equal(opt.status, 204, path);
      assert.ok((opt.headers.get("Access-Control-Allow-Methods") || opt.headers.get("Allow") || "").length > 0, path);
    }
  } finally { h.restore(); }
});

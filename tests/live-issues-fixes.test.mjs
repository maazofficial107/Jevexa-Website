import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import worker from "../worker.js";

const readAsset = (relPath) => readFile(new URL(`../${relPath}`, import.meta.url), "utf8");

const env = {
  SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_unit-test-fixture",
  SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture",
  JEVEXA_ENVIRONMENT: "production"
};

test("Issue 1: Document AI & OCR browse files trigger, external file input, and multi-format support", async () => {
  const html = await readAsset("index.html");
  const ocrJs = await readAsset("ocr.js");
  const css = await readAsset("styles.css");

  // #ocrFileInput must live outside #ocrDropzone so fileInput.click() never bubbles back to dropzone
  const dropzoneIdx = html.indexOf('id="ocrDropzone"');
  const fileInputIdx = html.indexOf('id="ocrFileInput"');
  const textInputIdx = html.indexOf('id="ocrTextInput"');
  assert.ok(dropzoneIdx !== -1 && fileInputIdx !== -1 && textInputIdx !== -1);
  assert.ok(fileInputIdx > dropzoneIdx && fileInputIdx < textInputIdx);
  const betweenDropAndInput = html.slice(dropzoneIdx, fileInputIdx);
  assert.ok(betweenDropAndInput.includes("</div>"), "#ocrDropzone must close before #ocrFileInput");

  // Explicit browse button and attached file badge with clear button
  assert.match(html, /<button[^>]*id="ocrBrowseBtn"[^>]*type="button"|<button[^>]*type="button"[^>]*id="ocrBrowseBtn"/);
  assert.match(html, /id="ocrFileBadge"/);
  assert.match(html, /id="ocrClearFileBtn"/);

  // Supports all 8 formats and avoids JEVEXA_SAFE_INTERACTION preventDefault interference on dropzone click
  for (const ext of [".pdf", ".png", ".jpg", ".webp", ".txt", ".csv", ".json", ".md"]) {
    assert.ok(ocrJs.includes(ext), `ocr.js must support ${ext}`);
    assert.ok(html.includes(ext), `index.html accept attribute must include ${ext}`);
  }
  assert.match(ocrJs, /fileInput\.addEventListener\('click',\s*\(e\)\s*=>\s*\{\s*e\.stopPropagation\(\);/);
  assert.match(ocrJs, /browseBtn\.addEventListener\('click'/);
  assert.match(ocrJs, /dropzone\.addEventListener\('click'/);
  // r150: upload is attach-only (no auto paid extraction, H-1); a new file
  // clears the stale/sample result instead of clearing the text box.
  assert.match(ocrJs, /clearResultForNewInput\(\);/);
  assert.doesNotMatch(ocrJs, /Analyzing with OCR/);
  assert.match(css, /\.ocr-browse-text\s*\{/);
  assert.match(css, /\.ocr-file-badge\s*\{/);
});

test("Issue 2: User & Admin Management client state, seat availability, and worker team persistence lifecycle", async () => {
  const html = await readAsset("index.html");
  const teamJs = await readAsset("team.js");

  assert.match(html, /id="teamInviteForm"[^>]*novalidate/);
  assert.match(html, /id="teamInviteError"/);
  assert.match(html, /id="teamAdminStatus"/);
  assert.match(html, /id="teamRoleSummary"/);

  // Default guest roster must leave an open seat on Free plan (maxSeats: 3)
  const defaultMembersMatch = teamJs.match(/const DEFAULT_MEMBERS = \[([\s\S]*?)\];/);
  assert.ok(defaultMembersMatch, "DEFAULT_MEMBERS must exist in team.js");
  const defaultCount = (defaultMembersMatch[1].match(/id:\s*'/g) || []).length;
  assert.ok(defaultCount >= 1 && defaultCount < 3, `DEFAULT_MEMBERS should have < 3 members so Free plan has open seat(s), got ${defaultCount}`);

  assert.match(teamJs, /setInviteError\(/);
  assert.match(teamJs, /setAdminStatus\(/);
  assert.match(teamJs, /if\s*\(res\.error\s*&&\s*res\.status\s*&&\s*res\.status\s*>=\s*400\)/);

  // Real Worker lifecycle test against authoritative team_members + team_audit_logs tables
  // (ME-07: verifies operational team records are NEVER written to Auth metadata)
  let authMetadataWrites = 0;
  const membersTable = [];
  const auditLogsTable = [];
  const ownerUser = {
    id: "9f6d10a8-e03a-4f6b-8aa2-5b7da1c42fb1",
    email: "owner@jevexaai.com",
    user_metadata: {},
    app_metadata: {}
  };

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(input);
    const method = options.method || "GET";
    if (url.pathname === "/auth/v1/user") {
      return Response.json(ownerUser);
    }
    if (url.pathname === "/rest/v1/user_credits") {
      return Response.json([{ plan: "free", balance: 100 }]);
    }
    if (url.pathname === "/rest/v1/team_members") {
      if (method === "GET") {
        return Response.json([...membersTable]);
      }
      if (method === "POST") {
        const body = JSON.parse(options.body || "{}");
        const row = Array.isArray(body) ? body[0] : body;
        const created = { id: `mem_${membersTable.length + 1}`, created_at: new Date().toISOString(), ...row };
        membersTable.push(created);
        return Response.json([created], { status: 201 });
      }
      if (method === "PATCH") {
        const patch = JSON.parse(options.body || "{}");
        const idFilter = (url.searchParams.get("id") || "").replace(/^eq\./, "");
        const emailFilter = (url.searchParams.get("email") || "").replace(/^eq\./, "").toLowerCase();
        const target = membersTable.find(m =>
          (idFilter && String(m.id) === idFilter) || (emailFilter && String(m.email || "").toLowerCase() === emailFilter)
        );
        if (!target) return Response.json([]);
        Object.assign(target, patch);
        return Response.json([target]);
      }
      if (method === "DELETE") {
        const idFilter = (url.searchParams.get("id") || "").replace(/^eq\./, "");
        const emailFilter = (url.searchParams.get("email") || "").replace(/^eq\./, "").toLowerCase();
        const idx = membersTable.findIndex(m =>
          (idFilter && String(m.id) === idFilter) || (emailFilter && String(m.email || "").toLowerCase() === emailFilter)
        );
        if (idx >= 0) {
          const [removed] = membersTable.splice(idx, 1);
          return Response.json([removed]);
        }
        return Response.json([]);
      }
    }
    if (url.pathname === "/rest/v1/team_audit_logs") {
      if (method === "GET") {
        return Response.json([...auditLogsTable]);
      }
      if (method === "POST") {
        const body = JSON.parse(options.body || "{}");
        const row = Array.isArray(body) ? body[0] : body;
        auditLogsTable.unshift({ id: `aud_${auditLogsTable.length + 1}`, created_at: new Date().toISOString(), ...row });
        return new Response(null, { status: 201 });
      }
    }
    if (url.pathname === `/auth/v1/admin/users/${ownerUser.id}` && method === "PUT") {
      authMetadataWrites++;
      return Response.json({ id: ownerUser.id });
    }
    return new Response("Not Found", { status: 404 });
  };

  try {
    const authHeaders = {
      "Content-Type": "application/json",
      Authorization: "Bearer test-token"
    };

    // 1. Invite member
    const inviteRes = await worker.fetch(new Request("https://jevexaai.com/api/team/invite", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ email: "alex@partner.io", role: "Admin", currentMemberCount: 1 })
    }), env);
    assert.equal(inviteRes.status, 200);
    const inviteData = await inviteRes.json();
    assert.equal(inviteData.ok, true);
    assert.equal(inviteData.member.email, "alex@partner.io");
    assert.equal(inviteData.member.role, "Admin");
    const memberId = inviteData.member.id;

    // 2. Duplicate invite must return 409
    const dupRes = await worker.fetch(new Request("https://jevexaai.com/api/team/invite", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ email: "alex@partner.io", role: "Member", currentMemberCount: 2 })
    }), env);
    assert.equal(dupRes.status, 409);

    // 3. GET /api/team/members returns persisted owner + invited member
    const listRes = await worker.fetch(new Request("https://jevexaai.com/api/team/members", {
      method: "GET",
      headers: authHeaders
    }), env);
    assert.equal(listRes.status, 200);
    const listData = await listRes.json();
    assert.equal(listData.members.length, 2);
    assert.equal(listData.members[1].email, "alex@partner.io");

    // 4. r164: a Pending Invite member cannot be suspended (409
    // pending_invite_status_locked); role change alone still works and
    // the member stays Pending Invite until they accept.
    const suspendRes = await worker.fetch(new Request("https://jevexaai.com/api/team/members", {
      method: "PATCH",
      headers: authHeaders,
      body: JSON.stringify({ id: memberId, email: "alex@partner.io", status: "Suspended" })
    }), env);
    assert.equal(suspendRes.status, 409);
    assert.equal((await suspendRes.json()).code, "pending_invite_status_locked");
    const patchRes = await worker.fetch(new Request("https://jevexaai.com/api/team/members", {
      method: "PATCH",
      headers: authHeaders,
      body: JSON.stringify({ id: memberId, email: "alex@partner.io", role: "Viewer" })
    }), env);
    assert.equal(patchRes.status, 200);
    const patchData = await patchRes.json();
    assert.equal(patchData.member.role, "Viewer");
    assert.equal(patchData.member.status, "Pending Invite");

    // 5. GET /api/team/audit returns real recorded events
    const auditRes = await worker.fetch(new Request("https://jevexaai.com/api/team/audit", {
      method: "GET",
      headers: authHeaders
    }), env);
    assert.equal(auditRes.status, 200);
    const auditData = await auditRes.json();
    assert.ok(auditData.logs.length >= 2);
    assert.ok(auditData.logs.some(l => l.action === "Member Invited" && l.details.includes("alex@partner.io")));

    // 6. DELETE /api/team/members removes member cleanly (no url ReferenceError)
    const delRes = await worker.fetch(new Request(`https://jevexaai.com/api/team/members?id=${encodeURIComponent(memberId)}&email=alex%40partner.io`, {
      method: "DELETE",
      headers: authHeaders
    }), env);
    assert.equal(delRes.status, 200);

    const afterDelRes = await worker.fetch(new Request("https://jevexaai.com/api/team/members", {
      method: "GET",
      headers: authHeaders
    }), env);
    const afterDelData = await afterDelRes.json();
    assert.equal(afterDelData.members.length, 1);
    assert.equal(authMetadataWrites, 0, "ME-07: team records must never be written to auth metadata");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Issue 3: Workflow Automation + Add Step persistence, action type editing, and Run/Export integration", async () => {
  const workflowsJs = await readAsset("workflows.js");

  // r150: owner-scoped cache keys + typed step editor.
  assert.match(workflowsJs, /const STATE_KEY = 'jevexa_workflow_state_cache'/);
  assert.match(workflowsJs, /const STEP_ACTION_LABELS = Object\.fromEntries/);
  assert.match(workflowsJs, /function commitPendingStepEdit\(\)/);
  assert.match(workflowsJs, /edit-step-action/);
  assert.match(workflowsJs, /saveCachedState\(\)/);
  assert.match(workflowsJs, /loadCachedState\(\)/);
});

test("Issue 4: Workspace back navigation preserves prior scroll position without unwanted jump down", async () => {
  const scriptJs = await readAsset("script.js");

  assert.match(scriptJs, /function captureStudioScroll\(/);
  assert.match(scriptJs, /window\.__jevexaSavedStudioScrollY/);
  assert.match(scriptJs, /window\.scrollTo\(\{\s*top:\s*restoreY,\s*left:\s*0,\s*behavior:\s*'instant'\s*\}\)/);
  assert.match(scriptJs, /chatbotToggle\?\.focus\(\{\s*preventScroll:\s*true\s*\}\)/);
  assert.match(scriptJs, /chatbotToggle\.focus\(\{\s*preventScroll:\s*true\s*\}\)/);
});

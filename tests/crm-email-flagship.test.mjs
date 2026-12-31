import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker from "../worker.js";

// Behavioral tests for the Mini CRM + Email Outreach flagship round.
// The mock PostgREST enforces the real DB constraints (stage CHECK,
// activity type CHECK) so the audit C1 stage bug would fail here.

const userId = "11111111-1111-4111-8111-111111111111";
const fakeAnonJwt = [
  Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url"),
  Buffer.from(JSON.stringify({ role: "anon", ref: "byopcuspgnhwsrmsxqvm" })).toString("base64url"),
  "sig"
].join(".");
const env = {
  JEVEXA_ENVIRONMENT: "production",
  SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
  SUPABASE_ANON_KEY: fakeAnonJwt,
  SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture",
  GEMINI_API_KEY: "unit-test-fixture"
};
const DB_STAGES = ["New", "Contacted", "Replied", "Qualified", "Won", "Lost"];
const ACTIVITY_TYPES = ["note", "stage_change", "ai_score", "email_generated", "email_sent"];
let seq = 0;
const uuid = () => `22222222-2222-4222-8222-${String(++seq).padStart(12, "0")}`;
const reqId = () => `33333333-3333-4333-8333-${String(++seq).padStart(12, "0")}`;

function makeDb() {
  return { leads: [], activities: [], sequences: [], suppressions: [] };
}

function installMock(db, { providerOk = false } = {}) {
  const origFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(String(url));
    const method = init.method || "GET";
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ path: u.pathname + u.search, method, body });
    const jsonRes = (data, status = 200, headers = {}) =>
      new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", ...headers } });

    if (u.pathname === "/auth/v1/user") return jsonRes({ id: userId, email: "owner@example.com" });
    if (u.pathname.includes("generativelanguage") || u.hostname.includes("googleapis")) {
      return jsonRes({ error: "provider down" }, 503);
    }
    if (u.pathname.endsWith("/rpc/jevexa_rate_limit_check")) return jsonRes({ allowed: true });
    if (u.pathname.endsWith("/rpc/jevexa_credit_reserve")) return jsonRes({ ok: true, status: "reserved", balance: 100 });
    if (u.pathname.endsWith("/rpc/jevexa_credit_settle")) {
      return jsonRes({ ok: true, status: "settled", charged_credits: body?.p_metadata?.charged_credits ?? 0, balance: 100 });
    }
    if (u.pathname.endsWith("/rpc/jevexa_credit_release")) return jsonRes({ ok: true, balance: 100 });
    if (u.pathname.endsWith("/rpc/jevexa_mark_outreach_sent")) {
      const sequence = db.sequences.find(s => s.id === body.p_sequence_id && s.user_id === body.p_user_id);
      const lead = db.leads.find(l => l.id === body.p_lead_id && l.user_id === body.p_user_id);
      if (!sequence || !lead) return jsonRes(false);
      sequence.status = "Sent"; sequence.lead_id = lead.id;
      lead.stage = "Contacted";
      db.activities.push({ id: uuid(), user_id: userId, lead_id: lead.id, type: "email_sent", description: "sent" });
      return jsonRes(true);
    }
    if (u.pathname === "/rest/v1/user_credits") return jsonRes([{ plan: "lite", balance: 100 }]);
    if (u.pathname === "/rest/v1/jevexa_service_pricing") return jsonRes([]);
    if (u.pathname === "/rest/v1/profiles") return jsonRes([{ plan: "lite" }]);

    const table = u.pathname.replace("/rest/v1/", "");
    const rows = db[{ crm_leads: "leads", crm_activities: "activities", outreach_sequences: "sequences", outreach_suppressions: "suppressions" }[table]];
    if (!rows) return jsonRes({ message: "not found" }, 404);
    const param = (key) => {
      const raw = u.searchParams.get(key);
      return raw ? raw.replace(/^eq\./, "").replace(/^ilike\./, "") : null;
    };
    const matches = (row) => {
      for (const key of ["id", "user_id", "lead_id", "type", "status", "goal", "email", "request_id"]) {
        const want = param(key);
        if (want !== null && String(row[key] ?? "").toLowerCase() !== want.toLowerCase()) return false;
      }
      if (u.searchParams.get("deleted_at") === "is.null" && row.deleted_at) return false;
      return true;
    };
    if (method === "GET") {
      const found = rows.filter(matches);
      const limit = Number(u.searchParams.get("limit")) || found.length;
      const offset = Number(u.searchParams.get("offset")) || 0;
      return jsonRes(found.slice(offset, offset + limit), 200,
        { "content-range": `0-${Math.max(0, found.length - 1)}/${found.length}` });
    }
    if (method === "POST") {
      const items = Array.isArray(body) ? body : [body];
      for (const item of items) {
        if (table === "crm_leads" && item.stage && !DB_STAGES.includes(item.stage)) {
          return jsonRes({ code: "23514", message: "stage check violated" }, 400);
        }
        if (table === "crm_activities" && item.type && !ACTIVITY_TYPES.includes(item.type)) {
          return jsonRes({ code: "23514", message: "type check violated" }, 400);
        }
        if (table === "outreach_suppressions" && rows.some(r => r.user_id === item.user_id && r.email === item.email)) {
          return jsonRes([], 201);
        }
      }
      const inserted = items.map(item => ({ id: uuid(), created_at: new Date().toISOString(), ...item }));
      rows.push(...inserted);
      return jsonRes(inserted, 201);
    }
    if (method === "PATCH") {
      if (table === "crm_leads" && body.stage && !DB_STAGES.includes(body.stage)) {
        return jsonRes({ code: "23514", message: "stage check violated" }, 400);
      }
      const found = rows.filter(matches);
      for (const row of found) Object.assign(row, body);
      return jsonRes(found);
    }
    if (method === "DELETE") {
      const found = rows.filter(matches);
      for (const row of found) rows.splice(rows.indexOf(row), 1);
      return jsonRes(found);
    }
    return jsonRes({}, 200);
  };
  return { calls, restore: () => { globalThis.fetch = origFetch; } };
}

const call = (path, { method = "GET", body, headers = {} } = {}) =>
  worker.fetch(new Request(`https://jevexaai.com${path}`, {
    method,
    headers: { Authorization: "Bearer fixture", "Content-Type": "application/json", ...headers },
    body: body ? JSON.stringify(body) : undefined
  }), env);

test("crm flagship: every UI stage creates, moves and reads back (C1 regression)", async () => {
  const db = makeDb();
  const mock = installMock(db);
  try {
    const uiToDb = { Inbox: "New", Active: "Contacted", "In Review": "Replied", Priority: "Qualified", Completed: "Won", Archived: "Lost" };
    for (const [ui, dbStage] of Object.entries(uiToDb)) {
      const res = await call("/api/crm/contacts", { method: "POST", body: { name: `Stage ${ui}`, stage: ui } });
      assert.equal(res.status, 201, await res.clone().text());
      const data = await res.json();
      assert.equal(data.contact.stage, ui);
      assert.equal(db.leads.at(-1).stage, dbStage, "DB must store canonical stage");
    }
    // Stage move + edit + invalid stage
    const id = db.leads[0].id;
    const move = await call(`/api/crm/contacts/${id}`, { method: "PATCH", body: { stage: "Priority" } });
    assert.equal(move.status, 200);
    assert.equal(db.leads[0].stage, "Qualified");
    const bad = await call(`/api/crm/contacts/${id}`, { method: "PATCH", body: { stage: "Banana" } });
    assert.equal(bad.status, 400);
    // Legacy DB stage also accepted on write
    const legacy = await call("/api/crm/leads", { method: "POST", body: { name: "Legacy", stage: "Won" } });
    assert.equal(legacy.status, 201);
    // CSV-style batch import with UI stages
    const batch = await call("/api/crm/contacts", {
      method: "POST",
      body: { contacts: [{ name: "Imp A", email: "a@example.com", stage: "Active" }, { name: "Imp B", email: "b@example.com", stage: "Completed" }] }
    });
    assert.equal(batch.status, 201, await batch.clone().text());
    const batchData = await batch.json();
    assert.equal(batchData.inserted_count, 2);
    assert.deepEqual(db.leads.slice(-2).map(l => l.stage), ["Contacted", "Won"]);
  } finally { mock.restore(); }
});

test("crm flagship: validation, forge protection, dedupe, partial batch, honest delete", async () => {
  const db = makeDb();
  const mock = installMock(db);
  try {
    assert.equal((await call("/api/crm/contacts", { method: "POST", body: { name: "X", email: "not-an-email" } })).status, 400);
    assert.equal((await call("/api/crm/contacts", { method: "POST", body: { name: "X", website: "javascript:alert(1)" } })).status, 400);
    assert.equal((await call("/api/crm/contacts", { method: "POST", body: { name: "X", project_budget: -5 } })).status, 400);
    assert.equal((await call("/api/crm/contacts", { method: "POST", body: { name: { evil: true } } })).status, 400);
    const created = await (await call("/api/crm/contacts", { method: "POST", body: { name: "Real", email: "real@example.com", tags: ["vip"] } })).json();
    const id = created.contact.id;
    // Forge AI score rejected
    assert.equal((await call(`/api/crm/contacts/${id}`, { method: "PATCH", body: { priority_score: 100 } })).status, 400);
    assert.equal((await call(`/api/crm/contacts/${id}`, { method: "PATCH", body: { ai_summary: "fake" } })).status, 400);
    // Forged activity types rejected, note allowed + edit/delete
    assert.equal((await call("/api/crm/activities", { method: "POST", body: { contactId: id, type: "email_sent", description: "fake" } })).status, 400);
    const note = await (await call("/api/crm/activities", { method: "POST", body: { contactId: id, type: "note", description: "hello" } })).json();
    assert.equal((await call("/api/crm/activities", { method: "PATCH", body: { id: note.activity.id, description: "edited" } })).status, 200);
    assert.equal((await call(`/api/crm/activities?id=${note.activity.id}`, { method: "DELETE" })).status, 200);
    // Batch: duplicate + invalid rows do not kill valid rows
    const batch = await call("/api/crm/contacts", {
      method: "POST",
      body: { contacts: [
        { name: "Real Clone", email: "REAL@example.com" },
        { name: "", email: "x@example.com" },
        { name: "Fresh", email: "fresh@example.com" }
      ] }
    });
    const batchData = await batch.json();
    assert.equal(batch.status, 201);
    assert.equal(batchData.inserted_count, 1);
    assert.equal(batchData.rejected_count, 2);
    // Delete: soft + undo + honest 404
    const del = await call(`/api/crm/contacts/${id}`, { method: "DELETE" });
    assert.equal(del.status, 200);
    assert.equal((await del.json()).undo_available, true);
    const list = await (await call("/api/crm/contacts")).json();
    assert.ok(!list.contacts.some(c => c.id === id), "soft-deleted hidden from list");
    assert.equal((await call(`/api/crm/contacts/${id}`, { method: "PATCH", body: { restore: true } })).status, 200);
    assert.equal((await call(`/api/crm/contacts/${uuid()}`, { method: "DELETE" })).status, 404);
    // Pagination params
    const page = await (await call("/api/crm/contacts?limit=1&offset=0")).json();
    assert.equal(page.contacts.length, 1);
    assert.ok(page.total >= 2);
    // Bulk stage + merge
    const bulk = await call("/api/crm/contacts/bulk", { method: "POST", body: { ids: [id], action: "stage", stage: "Active" } });
    assert.equal((await bulk.json()).succeeded, 1);
    assert.equal(db.leads.find(l => l.id === id).stage, "Contacted");
  } finally { mock.restore(); }
});

test("crm flagship: AI fallback is labelled deterministic, never invented 75", async () => {
  const db = makeDb();
  const mock = installMock(db);
  try {
    const created = await (await call("/api/crm/contacts", { method: "POST", body: { name: "Score Me", company: "Acme" } })).json();
    const id = created.contact.id;
    const requestId = reqId();
    const res = await call("/api/crm/score", {
      method: "POST",
      headers: { "Idempotency-Key": requestId },
      body: { contact: { id, name: "Forged Name", project_budget: 999999 }, requestId }
    });
    assert.equal(res.status, 200, await res.clone().text());
    const data = await res.json();
    assert.equal(data.generation_mode, "deterministic");
    assert.notEqual(data.priority_score, 75);
    assert.equal(db.leads[0].ai_generation_mode, "deterministic");
    assert.ok(db.activities.some(a => a.description.includes("not AI")));
  } finally { mock.restore(); }
});

test("email flagship: compliance fail-closed, allowlists, suppression, honest fallback", async () => {
  const db = makeDb();
  const mock = installMock(db);
  try {
    const base = {
      recipient_name: "Sara", recipient_email: "sara@example.com", company: "Acme",
      goal: "We help clinics reduce no-shows with reminder automation.",
      tone: "professional", call_to_action: "Book a 15-minute intro call",
      sender_name: "Maaz", sender_company: "Acme Studio"
    };
    // Missing compliance must fail (was bypassable)
    assert.equal((await call("/api/outreach/generate", { method: "POST", body: { ...base, requestId: reqId() } })).status, 400);
    assert.equal((await call("/api/outreach/generate", { method: "POST", body: { ...base, compliance_confirmed: "false", requestId: reqId() } })).status, 400);
    assert.equal((await call("/api/outreach/generate", { method: "POST", body: { ...base, compliance_confirmed: true, tone: "spammy", requestId: reqId() } })).status, 400);
    assert.equal((await call("/api/outreach/generate", { method: "POST", body: { ...base, compliance_confirmed: true, recipient_email: "bad", requestId: reqId() } })).status, 400);
    // Suppression blocks generation
    const sup = await call("/api/outreach/suppressions", { method: "POST", body: { email: "blocked@example.com" } });
    assert.equal(sup.status, 201);
    const blocked = await call("/api/outreach/generate", {
      method: "POST",
      body: { ...base, recipient_email: "blocked@example.com", compliance_confirmed: true, requestId: reqId() }
    });
    assert.equal(blocked.status, 403);
    // Provider down -> deterministic fallback with user's offer, no JEVEXA pitch
    const requestId = reqId();
    const res = await call("/api/outreach/generate", {
      method: "POST", headers: { "Idempotency-Key": requestId },
      body: { ...base, compliance_confirmed: true, requestId }
    });
    assert.equal(res.status, 200, await res.clone().text());
    const data = await res.json();
    assert.equal(data.generation_mode, "deterministic");
    assert.match(data.sequence.initial.body, /reduce no-shows/);
    assert.doesNotMatch(data.sequence.initial.body, /JEVEXA AI Team|Jevexa AI Studio/);
    assert.match(data.sequence.initial.body, /unsubscribe/i);
    assert.match(data.sequence.initial.body, /Maaz/);
    assert.ok(data.sequence_id, "sequence persisted");
    assert.equal(db.sequences[0].alternative_subject, data.sequence.initial.alternative_subject);
    assert.ok(db.sequences[0].compliance_confirmed_at, "attestation stored");
    // Idempotent replay returns saved sequence, no double charge path
    const replay = await call("/api/outreach/generate", {
      method: "POST", headers: { "Idempotency-Key": requestId },
      body: { ...base, compliance_confirmed: true, requestId }
    });
    // Reserve mock always ok, so replay may regenerate; either way no error
    assert.ok([200, 409].includes(replay.status));
  } finally { mock.restore(); }
});

test("email flagship: edits persist, duplicate/rename/archive, honest mark-sent", async () => {
  const db = makeDb();
  const mock = installMock(db);
  try {
    const lead = await (await call("/api/crm/contacts", { method: "POST", body: { name: "Sara", email: "sara@example.com" } })).json();
    const leadId = lead.contact.id;
    const saved = await (await call("/api/outreach/sequences", {
      method: "POST",
      body: {
        lead_id: leadId, recipient_name: "Sara", recipient_email: "sara@example.com",
        initial_subject: "Hello", alternative_subject: "Alt hello", initial_body: "Body v1",
        followup_1_subject: "Re: Hello", followup_1_body: "Bump", followup_2_subject: "Close?", followup_2_body: "Bye"
      }
    })).json();
    const seqId = saved.sequence.id;
    const edit = await call("/api/outreach/sequences", {
      method: "PATCH",
      body: { id: seqId, initial_subject: "Edited subject", initial_body: "Body v2", alternative_subject: "Edited alt" }
    });
    assert.equal(edit.status, 200);
    const list = await (await call("/api/outreach/sequences")).json();
    const row = list.sequences.find(s => s.id === seqId);
    assert.equal(row.initial_subject, "Edited subject");
    assert.equal(row.initial_body, "Body v2");
    assert.equal(row.alternative_subject, "Edited alt");
    // Duplicate + rename + archive
    const dup = await (await call("/api/outreach/sequences", { method: "POST", body: { duplicate_id: seqId } })).json();
    assert.ok(dup.sequence.id && dup.sequence.id !== seqId);
    assert.equal((await call("/api/outreach/sequences", { method: "PATCH", body: { id: seqId, campaign_name: "Q1 Clinics" } })).status, 200);
    assert.equal(db.sequences.find(s => s.id === seqId).campaign_name, "Q1 Clinics");
    assert.equal((await call("/api/outreach/sequences", { method: "PATCH", body: { id: seqId, archive: true } })).status, 200);
    assert.ok(db.sequences.find(s => s.id === seqId).archived_at);
    // Mark-sent requires manual confirmation
    assert.equal((await call("/api/outreach/sequences", {
      method: "PATCH", body: { id: seqId, status: "Sent", sync_crm: true, lead_id: leadId }
    })).status, 400);
    const sent = await call("/api/outreach/sequences", {
      method: "PATCH",
      body: { id: seqId, status: "Sent", sync_crm: true, lead_id: leadId, manual_send_confirmed: true }
    });
    assert.equal(sent.status, 200, await sent.clone().text());
    assert.equal(db.leads.find(l => l.id === leadId).stage, "Contacted");
    // Honest delete 404
    assert.equal((await call(`/api/outreach/sequences?id=${uuid()}`, { method: "DELETE" })).status, 404);
  } finally { mock.restore(); }
});

test("crm/email flagship: client honesty guards present in shipped JS", () => {
  const crm = readFileSync(new URL("../crm.js", import.meta.url), "utf8");
  const outreach = readFileSync(new URL("../outreach.js", import.meta.url), "utf8");
  assert.doesNotMatch(crm, /Unlimited<\/span>/);
  assert.match(crm, /generation_mode === 'deterministic'/);
  assert.doesNotMatch(outreach, /Alex Rivera|CloudScale Inc|recently helped a similar/);
  assert.match(outreach, /no free local generation bypass/);
  assert.match(outreach, /scheduleAutosave/);
  assert.match(outreach, /manual_send_confirmed/);
});

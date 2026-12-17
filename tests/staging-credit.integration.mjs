import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import worker, {calculateUsageCredits} from "../worker.js";

function readLocalVars(text) {
  const values = new Map();
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match) continue;
    if (values.has(match[1])) throw new Error("Duplicate local binding. Stopped before network access.");
    const value = match[2].replace(/^(['"])(.*)\1$/, "$2");
    values.set(match[1], value);
  }
  return values;
}

function responseHeaders(key, bearer = key) {
  return {
    apikey: key,
    ...(/^sb_(?:publishable|secret)_/.test(bearer) ? {} : { Authorization: `Bearer ${bearer}` }),
    "Content-Type": "application/json"
  };
}

async function api(path, { key, bearer = key, method = "GET", body = undefined, headers = {} }) {
  return fetch(`${supabaseUrl}${path}`, {
    method,
    redirect: "error",
    signal: AbortSignal.timeout(20000),
    headers: { ...responseHeaders(key, bearer), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
}

async function readJson(response) {
  return response.json().catch(() => null);
}

const args = process.argv.slice(2);
const publicRead = args.includes("--public-read-only");
const writeFixtures = args.includes("--write-fixtures");
const useOpenRouter = args.includes("--with-openrouter");
if (!["--config-only","--public-read-only","--preflight-only","--legacy-read-check",
  "--preflight-only --legacy-read-check","--write-fixtures","--write-fixtures --with-openrouter"].includes(args.join(" "))) {
  throw new Error("Select a staging mode, e.g. --config-only. Stopped before network access.");
}
const lines = await readFile(".dev.vars", "utf8").catch(error => {
  if (error.code === "ENOENT") return "";
  throw error;
});
const vars = readLocalVars(lines);
const supabaseUrl = (vars.get("SUPABASE_URL") || "").replace(/\/+$/, "");
const anonKey = vars.get("SUPABASE_ANON_KEY");
const serviceKey = vars.get("SUPABASE_SERVICE_ROLE_KEY");
const openRouterApiKey = vars.get("OPENROUTER_API_KEY");
const EXPECTED_STAGING_PROJECT_HOST = "qibnzlmgewlwzdrihcrs.supabase.co";
const required = ["SUPABASE_URL", "SUPABASE_ANON_KEY", "JEVEXA_ENVIRONMENT"];
if (!publicRead) required.push("SUPABASE_SERVICE_ROLE_KEY");
if (useOpenRouter) required.push("OPENROUTER_API_KEY");
const missing = required
  .filter(name => !vars.get(name)?.trim());
const confirmed = process.env.JEVEXA_STAGING_CONFIRM === "jevexa-staging";
let validTarget = false;
try {
  const projectUrl = new URL(supabaseUrl);
  validTarget = projectUrl.origin === "https://" + EXPECTED_STAGING_PROJECT_HOST
    && !projectUrl.username && !projectUrl.password && projectUrl.pathname === "/"
    && !projectUrl.search && !projectUrl.hash;
} catch { /* Report configuration by name only. */ }
if (missing.length) console.error("Missing .dev.vars bindings:", missing.join(", "));
if (supabaseUrl && !validTarget) console.error("Invalid staging target: SUPABASE_URL");
if (vars.get("JEVEXA_ENVIRONMENT") && vars.get("JEVEXA_ENVIRONMENT") !== "staging") {
  console.error("Invalid staging mode: JEVEXA_ENVIRONMENT");
}
function matchesRole(value, role) {
  if (!value) return false;
  if (value.startsWith(role === "anon" ? "sb_publishable_" : "sb_secret_")) return true;
  try {
    const claims = JSON.parse(Buffer.from(value.split(".")[1], "base64url").toString("utf8"));
    return claims.role === role && claims.ref + ".supabase.co" === EXPECTED_STAGING_PROJECT_HOST;
  } catch { return false; }
}
const rolesValid = matchesRole(anonKey, "anon") && (publicRead || matchesRole(serviceKey, "service_role"));
if (!missing.length && !rolesValid) console.error("Verify the public and private staging key types and project.");
const configured = !missing.length && validTarget && rolesValid && vars.get("JEVEXA_ENVIRONMENT") === "staging";
if (!confirmed) console.error("Network checks require process setting JEVEXA_STAGING_CONFIRM.");
if (process.argv.includes("--config-only")) {
  console.log("Network requests: 0");
  process.exit(configured ? 0 : 1);
}
if (!configured || !confirmed) throw new Error("Staging configuration guard stopped before network access.");

const results = [];
const createdUsers = [];
const reservations = new Map();

function passed(name) {
  results.push({ name, passed: true });
  console.log(`PASS ${name}`);
}

function makeTestCredentials() {
  const suffix = randomUUID();
  return {
    email: `jevexa-credit-${suffix}@example.com`,
    password: randomBytes(36).toString("base64url")
  };
}

async function createTestUser() {
  const credentials = makeTestCredentials();
  const response = await api("/auth/v1/admin/users", {
    key: serviceKey,
    method: "POST",
    body: {
      email: credentials.email,
      password: credentials.password,
      email_confirm: true,
      user_metadata: { jevexa_staging_credit_test: true }
    }
  });
  const payload = await readJson(response);
  assert.equal(response.ok, true, `Staging test-user creation failed (HTTP ${response.status}).`);
  assert.ok(payload?.id, "Staging Auth API did not return a new test-user ID.");
  createdUsers.push({ id: payload.id, email: credentials.email });

  const login = await api("/auth/v1/token?grant_type=password", {
    key: anonKey,
    method: "POST",
    body: credentials
  });
  const session = await readJson(login);
  assert.equal(login.ok, true, `Staging test-user login failed (HTTP ${login.status}).`);
  assert.ok(session?.access_token, "Staging Auth API did not return a test session.");
  return { id: payload.id, token: session.access_token, ...credentials };
}

async function getRows(path, bearer = serviceKey, key = serviceKey) {
  const response = await api(path, { key, bearer });
  assert.equal(response.ok, true, `Staging read failed (HTTP ${response.status}).`);
  const rows = await readJson(response);
  assert.ok(Array.isArray(rows), "Expected a row list from Supabase REST.");
  return rows;
}

async function callRpc(name, args, bearer = serviceKey, key = serviceKey) {
  const response = await api(`/rest/v1/rpc/${name}`, {
    key,
    bearer,
    method: "POST",
    body: args
  });
  return { response, payload: await readJson(response) };
}

async function releaseOutstandingReservations() {
  for (const [requestId, userId] of reservations) {
    const { response, payload } = await callRpc("jevexa_credit_release", {
      p_user_id: userId,
      p_request_id: requestId
    });
    if (response.ok && payload?.ok === true) reservations.delete(requestId);
  }
}

try {
  const authSettings = await api("/auth/v1/settings", { key: anonKey });
  assert.ok(authSettings.ok, `Staging Auth configuration read failed (HTTP ${authSettings.status}).`);
  if (publicRead) {
    const settings = await readJson(authSettings);
    assert.equal(settings?.external?.email, true);
    passed("staging Auth responds and email sign-in is configured");
    const relations = ["user_credits", "credit_reservations", "credit_transactions", "jevexa_service_pricing",
      "chat_sessions", "user_memories", "team_members", "crm_leads", "crm_activities", "outreach_sequences", "support_tickets"];
    let unavailable = 0;
    for (const table of relations) {
      const response = await api(`/rest/v1/${table}?select=*&limit=0`, { key: anonKey });
      const result = await readJson(response);
      if (response.ok && Array.isArray(result) && result.length === 0) {
        console.log(`REVIEW ${table} accepts a zero-row anonymous query. Verify RLS separately.`);
      } else if ([401, 403].includes(response.status) && result?.code === "42501") {
        console.log(`DENIED anonymous SELECT on ${table}`);
      } else {
        unavailable++;
        console.log(`UNVERIFIED ${table} HTTP ${response.status}${result?.code === "PGRST205" ? " PGRST205" : ""}`);
      }
    }
    console.log("Read-only checks complete. No records requested or modified.");
    process.exit(unavailable ? 1 : 0);
  }
  // Match the column lists from the metadata-only SQL, using only zero-row GETs.
  const catalog = await readFile(new URL("../scripts/verify-staging-schema.sql", import.meta.url), "utf8");
  const expected = [...catalog.split("), required_functions")[0].matchAll(/\('([a-z_]+)', '([a-z0-9_,]+)'\)/g)];
  assert.equal(expected.length, 11, "Review catalog contract before any staging writes.");
  let unavailable = 0;
  for (const [, name, columns] of expected) {
    const response = await api(`/rest/v1/${name}?select=${columns}&limit=0`, { key: serviceKey });
    const rows = await readJson(response);
    if (!response.ok || !Array.isArray(rows) || rows.length) {
      const code = ["PGRST205","PGRST204","42703","42501"].includes(rows?.code) ? rows.code : "review";
      console.error(`UNVERIFIED ${name} HTTP ${response.status} ${code}`);
      unavailable++;
    }
  }
  if (!unavailable) passed("server can query all required columns on 11 tables with limit=0");
  // The old 3-parameter settlement RPC cannot record the surcharge or metadata.
  // Check this independently so an unrelated missing table cannot mask API drift.
  const schemaResponse = await api("/rest/v1/", { key: serviceKey, headers: { Accept: "application/openapi+json" } });
  const schema = await readJson(schemaResponse);
  const requiredRpcs = {
    jevexa_guest_limit: "p_hash,p_tool",
    jevexa_credit_reserve: "p_user_id,p_request_id,p_service,p_estimated_tokens",
    jevexa_credit_release: "p_user_id,p_request_id",
    jevexa_credit_settle: "p_user_id,p_request_id,p_usage_tokens,p_extra_credits,p_metadata",
    jevexa_credit_adjust: "p_user_id,p_request_id,p_amount,p_type,p_description,p_service",
    jevexa_mark_outreach_sent: "p_user_id,p_sequence_id,p_lead_id"
  };
  let rpcIssues = 0;
  for (const [name, params] of Object.entries(requiredRpcs)) {
    const spec = schema?.paths?.["/rpc/" + name]?.post?.parameters?.find(p => p.in === "body")?.schema;
    const inputs = Object.keys(spec?.properties || {});
    const fields = params.split(",");
    if (!schemaResponse.ok || inputs.length !== fields.length || !fields.every(field => inputs.includes(field))) {
      console.error("UNVERIFIED RPC", name, inputs.length ? "argument mismatch" : "not visible");
      rpcIssues++;
    }
  }
  const pricingRows = await getRows(
    "/rest/v1/jevexa_service_pricing?select=service_key,integration_status,fixed_credits,credits_per_1000_tokens,enabled"
  );
  const pricing = new Map(pricingRows.map(row => [row.service_key, row]));
  let rateIssues = 0;
  const expectedRates = { ai_chat: 1, ai_chat_pro: 2.5, ai_chat_max: 8, ai_chat_ultra: 8,
    content_generation: 1, mini_crm: 1, email_outreach: 1, document_ocr: 1, social_assistant: 1,
    business_analytics: 1, workflow_automation: 1, data_management: 1 };
  for (const [name, rate] of Object.entries(expectedRates)) {
    const row = pricing.get(name);
    if (!row?.enabled || !["available", "partial"].includes(row.integration_status) ||
        row.fixed_credits !== null || row.credits_per_1000_tokens !== rate) {
      console.error("UNVERIFIED Unexpected usage rate for", name, !row ? "missing" : !row.enabled ? "disabled" : "mismatch");
      rateIssues++;
    }
  }
  if (unavailable || rpcIssues || rateIssues) {
    console.error(`READ_ONLY_PREFLIGHT=blocked tables=${unavailable} functions=${rpcIssues} prices=${rateIssues}. No fixtures created.`);
    process.exit(1);
  }
  passed("six RPC argument sets, eight metered services and fractional pricing for all chat tiers");
  if (process.argv.includes("--legacy-read-check")) {
    const billingPermissionProbe = await api("/rest/v1/billing_orders?select=id&limit=0", {
      key: serviceKey
    });
    assert.equal(
      billingPermissionProbe.ok,
      true,
      `Safepay staging billing-order SELECT permission failed (HTTP ${billingPermissionProbe.status}).`
    );
    console.log(
      `READ_ONLY_SAFEPAY_BILLING_ORDER_SELECT=${billingPermissionProbe.ok}; http_status=${billingPermissionProbe.status}`
    );
  }
  if (!writeFixtures) {
    console.log("READ_ONLY_PREFLIGHT=passed; no staging data was changed");
    process.exit(0);
  }

  const userA = await createTestUser();
  const userB = await createTestUser();
  assert.notEqual(userA.id, userB.id);
  passed("prepared two isolated, confirmed staging-only test users");

  for (const user of [userA, userB]) {
    const wallets = await getRows(
      `/rest/v1/user_credits?select=user_id,balance,monthly_allowance&user_id=eq.${user.id}`,
      user.token,
      anonKey
    );
    const grants = await getRows(
      `/rest/v1/credit_transactions?select=id,amount,type,reference&user_id=eq.${user.id}&reference=eq.${encodeURIComponent(`signup:${user.id}`)}`,
      user.token,
      anonKey
    );
    assert.equal(wallets.length, 1, "New Auth user must receive exactly one wallet.");
    assert.equal(wallets[0].balance, 100, "New Auth user must receive 100 signup credits.");
    assert.equal(grants.length, 1, "New Auth user must receive exactly one welcome ledger entry.");
    assert.equal(grants[0].amount, 100);
    assert.equal(grants[0].type, "welcome");
  }
  passed("signup trigger provisions exactly one 100-credit wallet and welcome entry");

  const duplicateResponse = await api("/auth/v1/admin/users", {
    key: serviceKey,
    method: "POST",
    body: {
      email: userA.email,
      password: userA.password,
      email_confirm: true,
      user_metadata: { jevexa_staging_credit_test: true }
    }
  });
  assert.ok([400, 409, 422].includes(duplicateResponse.status),
    `Expected a duplicate signup rejection (HTTP ${duplicateResponse.status}).`);
  const usersByEmail = await getRows(
    `/rest/v1/user_credits?select=user_id,balance&user_id=eq.${userA.id}`,
    userA.token,
    anonKey
  );
  const duplicateGrants = await getRows(
    `/rest/v1/credit_transactions?select=id&user_id=eq.${userA.id}&reference=eq.${encodeURIComponent(`signup:${userA.id}`)}`,
    userA.token,
    anonKey
  );
  assert.equal(usersByEmail.length, 1);
  assert.equal(duplicateGrants.length, 1);
  passed("duplicate signup retry does not duplicate the wallet or welcome grant");

  for (const [user, other] of [[userA, userB], [userB, userA]]) {
    const ownWallet = await getRows(
      `/rest/v1/user_credits?select=user_id&user_id=eq.${user.id}`,
      user.token,
      anonKey
    );
    const otherWallet = await getRows(
      `/rest/v1/user_credits?select=user_id&user_id=eq.${other.id}`,
      user.token,
      anonKey
    );
    const ownLedger = await getRows(
      `/rest/v1/credit_transactions?select=user_id&user_id=eq.${user.id}`,
      user.token,
      anonKey
    );
    const otherLedger = await getRows(
      `/rest/v1/credit_transactions?select=user_id&user_id=eq.${other.id}`,
      user.token,
      anonKey
    );
    assert.equal(ownWallet.length, 1);
    assert.equal(otherWallet.length, 0);
    assert.ok(ownLedger.length >= 1);
    assert.equal(otherLedger.length, 0);
  }
  passed("RLS isolates balances and ledgers between both staging users");

  const walletBeforeWrite = await getRows(
    `/rest/v1/user_credits?select=balance&user_id=eq.${userA.id}`,
    userA.token,
    anonKey
  );
  const writeProbe = await api(`/rest/v1/user_credits?user_id=eq.${userA.id}`, {
    key: anonKey,
    bearer: userA.token,
    method: "PATCH",
    body: { balance: walletBeforeWrite[0].balance },
    headers: { Prefer: "return=representation" }
  });
  const writeRows = await readJson(writeProbe);
  assert.ok((writeProbe.ok && Array.isArray(writeRows) && writeRows.length === 0)
    || (writeProbe.status === 403 && writeRows?.code === "42501"),
    `Expected an RLS-filtered update or permission denial (HTTP ${writeProbe.status}).`);
  const walletAfterWrite = await getRows(
    `/rest/v1/user_credits?select=balance&user_id=eq.${userA.id}`,
    userA.token,
    anonKey
  );
  assert.equal(walletAfterWrite[0].balance, walletBeforeWrite[0].balance);

  const clientRpcChecks = await Promise.all([
    callRpc("jevexa_credit_quote", {
      p_service: "ai_chat",
      p_estimated_tokens: 1000
    }, userA.token, anonKey),
    callRpc("jevexa_credit_reserve", {
      p_user_id: userA.id,
      p_request_id: randomUUID(),
      p_service: "ai_chat",
      p_estimated_tokens: 1000
    }, userA.token, anonKey),
    callRpc("jevexa_credit_settle", {
      p_user_id: userA.id,
      p_request_id: randomUUID(),
      p_usage_tokens: 1000
    }, userA.token, anonKey),
    callRpc("jevexa_credit_release", {
      p_user_id: userA.id,
      p_request_id: randomUUID()
    }, userA.token, anonKey),
    callRpc("jevexa_credit_adjust", {
      p_user_id: randomUUID(),
      p_request_id: randomUUID(),
      p_amount: 1,
      p_type: "grant",
      p_description: "Staging permission probe",
      p_service: null
    }, userA.token, anonKey)
  ]);
  assert.ok(
    clientRpcChecks.every(({ response, payload }) => response.status === 403 && payload?.code === "42501"),
    "Expected an explicit permission denial for each privileged credit RPC."
  );
  passed("browser wallet writes and all five privileged credit RPCs are denied");

  const requestIds = [randomUUID(), randomUUID(), randomUUID()];
  const outcomes = await Promise.all(requestIds.map(async requestId => {
    const result = await callRpc("jevexa_credit_reserve", {
      p_user_id: userA.id,
      p_request_id: requestId,
      p_service: "content_generation",
      p_estimated_tokens: 50000
    });
    return { requestId, ...result };
  }));
  for (const outcome of outcomes) {
    if (outcome.response.ok && outcome.payload?.ok === true && outcome.payload.status === "reserved") {
      reservations.set(outcome.requestId, userA.id);
      assert.equal(outcome.payload.reserved_credits, 0.1);
    }
  }
  const succeeded = outcomes.filter(outcome => outcome.response.ok && outcome.payload?.ok === true);
  assert.equal(succeeded.length, 3);
  assert.equal((await getRows(
    '/rest/v1/user_credits?select=balance&user_id=eq.' + userA.id,
    userA.token, anonKey
  ))[0].balance, 99.7);
  const [toSettle, toRelease, unaffordable] = succeeded;
  const refused = await callRpc("jevexa_credit_settle", {
    p_user_id: userA.id, p_request_id: unaffordable.requestId, p_usage_tokens: 100000,
    p_metadata: {charged_credits: 100}
  });
  assert.equal(refused.payload?.error, "insufficient_credits");
  reservations.delete(unaffordable.requestId);
  passed("three concurrent holds serialize and an unaffordable settlement releases its hold");

  const settlement = await callRpc("jevexa_credit_settle", {
    p_user_id: userA.id,
    p_request_id: toSettle.requestId,
    p_usage_tokens: 1000, p_metadata: {charged_credits: 1}
  });
  assert.equal(settlement.response.ok, true);
  assert.equal(settlement.payload?.ok, true);
  assert.equal(settlement.payload.charged_credits, 1);
  reservations.delete(toSettle.requestId);

  const duplicateReserve = await callRpc("jevexa_credit_reserve", {
    p_user_id: userA.id,
    p_request_id: toSettle.requestId,
    p_service: "content_generation",
    p_estimated_tokens: 50000
  });
  assert.equal(duplicateReserve.payload?.duplicate, true);
  assert.equal(duplicateReserve.payload.status, "settled");

  const duplicateSettlement = await callRpc("jevexa_credit_settle", {
    p_user_id: userA.id,
    p_request_id: toSettle.requestId,
    p_usage_tokens: 1000, p_metadata: {charged_credits: 1}
  });
  assert.equal(duplicateSettlement.payload?.duplicate, true);
  assert.equal(duplicateSettlement.payload.charged_credits, 1);

  const release = await callRpc("jevexa_credit_release", {
    p_user_id: userA.id,
    p_request_id: toRelease.requestId
  });
  assert.equal(release.payload?.ok, true);
  reservations.delete(toRelease.requestId);
  const duplicateRelease = await callRpc("jevexa_credit_release", {
    p_user_id: userA.id,
    p_request_id: toRelease.requestId
  });
  assert.equal(duplicateRelease.payload?.duplicate, true);
  assert.equal((await getRows(
    `/rest/v1/user_credits?select=balance&user_id=eq.${userA.id}`,
    userA.token,
    anonKey
  ))[0].balance, 99);
  passed("token-based settlement, duplicate request handling, and idempotent release");

  const duplicateRequestId = randomUUID();
  const duplicateOutcomes = await Promise.all([
    callRpc("jevexa_credit_reserve", {
      p_user_id: userB.id,
      p_request_id: duplicateRequestId,
      p_service: "content_generation",
      p_estimated_tokens: 50000
    }),
    callRpc("jevexa_credit_reserve", {
      p_user_id: userB.id,
      p_request_id: duplicateRequestId,
      p_service: "content_generation",
      p_estimated_tokens: 50000
    })
  ]);
  if (duplicateOutcomes.some(outcome =>
    outcome.response.ok && outcome.payload?.ok === true && outcome.payload.status === "reserved"
  )) {
    reservations.set(duplicateRequestId, userB.id);
  }
  assert.ok(duplicateOutcomes.every(outcome => outcome.response.ok && outcome.payload?.ok === true));
  assert.equal(duplicateOutcomes.filter(outcome => outcome.payload.duplicate === false).length, 1);
  assert.equal(duplicateOutcomes.filter(outcome => outcome.payload.duplicate === true).length, 1);
  assert.equal(duplicateOutcomes.find(outcome => outcome.payload.duplicate === false).payload.reserved_credits, 0.1);
  const duplicateUserBalance = await getRows(
    `/rest/v1/user_credits?select=balance&user_id=eq.${userB.id}`,
    userB.token,
    anonKey
  );
  assert.equal(duplicateUserBalance[0].balance, 99.9);
  const duplicateRequestRelease = await callRpc("jevexa_credit_release", {
    p_user_id: userB.id,
    p_request_id: duplicateRequestId
  });
  assert.equal(duplicateRequestRelease.response.ok, true);
  assert.equal(duplicateRequestRelease.payload?.ok, true);
  reservations.delete(duplicateRequestId);
  assert.equal((await getRows(
    `/rest/v1/user_credits?select=balance&user_id=eq.${userB.id}`,
    userB.token,
    anonKey
  ))[0].balance, 100);
  passed("simultaneous identical requests reserve once and release once");

  const otherReservations = await getRows(
    `/rest/v1/credit_reservations?select=user_id&user_id=eq.${userA.id}`,
    userB.token,
    anonKey
  );
  assert.equal(otherReservations.length, 0);

  const usageRows = await getRows(
    `/rest/v1/credit_transactions?select=id,amount,request_id,metadata&user_id=eq.${userA.id}&request_id=eq.${toSettle.requestId}`,
    userA.token,
    anonKey
  );
  assert.equal(usageRows.length, 1);
  assert.equal(usageRows[0].amount, -1);
  assert.equal(usageRows[0].metadata?.total_tokens, 1000);

  passed("settled usage is visible as one matching ledger row");

  for (const { user, rid, expectedStatus } of [
    { user: userA, rid: toSettle.requestId, expectedStatus: "settled" },
    { user: userA, rid: toRelease.requestId, expectedStatus: "released" },
    { user: userB, rid: toSettle.requestId, expectedStatus: "missing" }
  ]) {
    const response = await worker.fetch(new Request("https://jevexa-staging.test/api/credits/reconcile", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${user.token}` },
      body: JSON.stringify({ requestId: rid })
    }), {
      JEVEXA_ENVIRONMENT: "staging", SUPABASE_URL: supabaseUrl,
      SUPABASE_ANON_KEY: anonKey, SUPABASE_SERVICE_ROLE_KEY: serviceKey
    });
    const result = await readJson(response);
    assert.equal(response.status, 200);
    assert.ok(result?.status === expectedStatus && result?.requestId === rid, "Reconciliation mismatch.");
    if (expectedStatus === "settled") assert.equal(result.chargedCredits, 1);
  }
  passed("Worker reconciliation confirms settled, released and cross-account missing states");

  const [finalWalletA, finalWalletB] = await Promise.all([
    getRows(`/rest/v1/user_credits?select=balance&user_id=eq.${userA.id}`, userA.token, anonKey),
    getRows(`/rest/v1/user_credits?select=balance&user_id=eq.${userB.id}`, userB.token, anonKey)
  ]);
  assert.equal(finalWalletA[0].balance, 99);
  assert.equal(finalWalletB[0].balance, 100);
  passed("final balances and usage-history ledger agree");

  const refundRequestId = randomUUID();
  const refundArgs = {
    p_user_id: userA.id,
    p_request_id: refundRequestId,
    p_amount: 1,
    p_type: "refund",
    p_description: "Staging idempotent refund regression",
    p_service: "ai_chat"
  };
  const [refund, duplicateRefund] = await Promise.all([
    callRpc("jevexa_credit_adjust", refundArgs),
    callRpc("jevexa_credit_adjust", refundArgs)
  ]);
  assert.equal(refund.response.ok, true);
  assert.equal(refund.payload?.ok, true);
  assert.equal(duplicateRefund.response.ok, true);
  assert.equal(duplicateRefund.payload?.ok, true);
  assert.equal([refund, duplicateRefund].filter(result => result.payload.duplicate === false).length, 1);
  assert.equal([refund, duplicateRefund].filter(result => result.payload.duplicate === true).length, 1);
  const refundLedger = await getRows(
    `/rest/v1/credit_transactions?select=amount,type,request_id&user_id=eq.${userA.id}&request_id=eq.${refundRequestId}`,
    userA.token,
    anonKey
  );
  assert.equal(refundLedger.length, 1);
  assert.equal(refundLedger[0].amount, 1);
  assert.equal(refundLedger[0].type, "refund");
  assert.equal((await getRows(
    `/rest/v1/user_credits?select=balance&user_id=eq.${userA.id}`,
    userA.token,
    anonKey
  ))[0].balance, 100);
  passed("concurrent duplicate refunds grant credits and write ledger exactly once");

  if (useOpenRouter) {
    const liveRequestId = randomUUID();
    const liveResponse = await worker.fetch(new Request("https://jevexa-staging.test/api/chat", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${userB.token}`,
        "Idempotency-Key": liveRequestId
      },
      body: JSON.stringify({ message: "Reply with exactly the word OK.", tier: "lite" })
    }), {
      JEVEXA_ENVIRONMENT: "staging",
      SUPABASE_URL: supabaseUrl,
      SUPABASE_ANON_KEY: anonKey,
      SUPABASE_SERVICE_ROLE_KEY: serviceKey,
      OPENROUTER_API_KEY: openRouterApiKey
    });
    const livePayload = await readJson(liveResponse);
    assert.equal(
      liveResponse.status,
      200,
      `Live staging OpenRouter Worker request failed (HTTP ${liveResponse.status}).`
    );
    assert.equal(typeof livePayload?.reply, "string");
    assert.ok(livePayload.providerUsed === "OpenRouter", "Provider mismatch.");
    assert.ok(livePayload.reply.trim().length > 0);
    assert.ok(Number.isInteger(livePayload.totalTokens) && livePayload.totalTokens > 0);
    assert.equal(livePayload.creditsCharged, calculateUsageCredits({totalTokens: livePayload.totalTokens}).credits);
    assert.ok(Number.isFinite(livePayload.creditsRemaining) && livePayload.creditsRemaining >= 0);
    assert.equal(livePayload.usageEstimated, false);
    const liveLedger = await getRows(
      `/rest/v1/credit_transactions?select=amount,request_id,metadata&user_id=eq.${userB.id}&request_id=eq.${liveRequestId}`,
      userB.token,
      anonKey
    );
    assert.equal(liveLedger.length, 1);
    assert.equal(liveLedger[0].amount, -livePayload.creditsCharged);
    assert.equal(liveLedger[0].metadata?.total_tokens, livePayload.totalTokens);
    passed("real OpenRouter Lite request recorded measured tokens and charged the exact fractional amount");
  } else {
    console.log("SKIP real OpenRouter Worker request. No provider opt-in.");
  }
} finally {
  await releaseOutstandingReservations();
  if (createdUsers.length) {
    console.log(`NOTE ${createdUsers.length} staging test users and their audit rows were retained; no test data was deleted.`);
  }
}

console.log(`STAGING_INTEGRATION_RESULTS=${results.filter(result => result.passed).length}/${results.length}`);

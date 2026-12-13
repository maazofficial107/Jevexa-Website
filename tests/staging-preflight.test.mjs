import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

// Exercise the actual CLI in a separate process. No real settings file or HTTP.
function run(mode, scenario) {
  const target = new URL("./staging-credit.integration.mjs", import.meta.url).href;
  const child = spawnSync(process.execPath, ["--input-type=module", "-"], {
    encoding: "utf8", timeout: 15000,
    input: `
      import fs from "node:fs/promises";
      import { syncBuiltinESMExports } from "node:module";
      const read = fs.readFile;
      const scenario = ${JSON.stringify(scenario)};
      const origin = "https://qibnzlmgewlwzdrihcrs.supabase.co";
      process.argv = ["node", "staging", ...${JSON.stringify(mode)}];
      process.env.JEVEXA_STAGING_CONFIRM = "jevexa-staging";
      fs.readFile = async (file, enc) => {
        if (file instanceof URL && file.pathname.endsWith("/verify-staging-schema.sql")) return read(file, enc);
        if (file !== ".dev.vars") throw Error("Unexpected file");
        return ["JEVEXA_ENVIRONMENT=staging", "SUPABASE_URL=" + origin, "SUPABASE_ANON_KEY=sb_publishable_fixture",
          "SUPABASE_SERVICE_ROLE_KEY=sb_secret_fixture", "OPENROUTER_API_KEY=offline-only",
          scenario === "duplicate" ? "SUPABASE_URL=" + origin : ""].join("\\n");
      };
      syncBuiltinESMExports();
      globalThis.fetch = async (input, init) => {
        const url = new URL(input);
        if (init.method !== "GET" || url.origin !== origin || init.redirect !== "error") throw Error("Unsafe request");
        if (url.pathname === "/auth/v1/settings") return Response.json({ external: {email: true} });
        if (init.headers.Authorization || init.headers.apikey !== "sb_secret_fixture") throw Error("Unexpected headers");
        if (url.pathname === "/rest/v1/") {
          const signatures = {
            credit_quote: "service estimated_tokens", credit_reserve: "user_id request_id service estimated_tokens",
            credit_release: "user_id request_id", credit_adjust: "user_id request_id amount type description service",
            credit_settle: "user_id request_id usage_tokens" + (scenario === "legacy" ? "" : " extra_credits metadata"),
            mark_outreach_sent: "user_id sequence_id lead_id"
          };
          const paths = {};
          for (const [name, args] of Object.entries(signatures)) {
            const properties = Object.fromEntries(args.split(" ").map(a => ["p_" + a, {}]));
            paths["/rpc/jevexa_" + name] = { post: { parameters: [{ in: "body", schema: { properties } }] } };
          }
          return Response.json({paths});
        }
        if (url.searchParams.get("limit") === "0") {
          console.log("ZERO_ROW");
          if (scenario === "missing" && url.pathname.endsWith("/chat_sessions")) {
            return Response.json({code:"PGRST205", message:"private-upstream-text"}, {status:404});
          }
          return Response.json([]);
        }
        if (!url.pathname.endsWith("/jevexa_service_pricing")) throw Error("Unexpected read");
        const prices = {ai_chat:1,ai_chat_pro:3,ai_chat_max:18,ai_chat_ultra:18};
        return Response.json([...Object.keys(prices),"content_generation","mini_crm","email_outreach","document_ocr",
          "social_assistant","business_analytics","workflow_automation","data_management"].map(service_key => ({
            service_key, integration_status:"available", enabled:true, fixed_credits:prices[service_key] ?? null,
            credits_per_1000_tokens:prices[service_key] ? null : scenario === "bad-price" && service_key === "document_ocr" ? 2 : 1
          })));
      };
      await import(${JSON.stringify(target)});
    `
  });
  assert.ifError(child.error);
  const output = child.stdout + child.stderr;
  assert.doesNotMatch(output, /private-upstream-text|sb_secret_fixture|sb_publishable_fixture|offline-only|Unsafe request/);
  return { status: child.status, output };
}

test("staging preflight checks 11 column sets without writes or provider calls", () => {
  const result = run(["--preflight-only"], "ok");
  assert.equal(result.status, 0, result.output);
  assert.equal(result.output.match(/ZERO_ROW/g)?.length, 11);
  assert.match(result.output, /READ_ONLY_PREFLIGHT=passed/);
});

test("staging refuses fixture creation on absent tables, price drift or duplicate settings", () => {
  for (const [scenario, expected] of Object.entries({
    missing: /chat_sessions HTTP 404 PGRST205/,
    legacy: /jevexa_credit_settle argument mismatch/,
    "bad-price": /Unexpected usage rate for document_ocr/,
    duplicate: /Duplicate local binding/
  })) {
    const result = run(["--write-fixtures"], scenario);
    assert.equal(result.status, 1);
    assert.match(result.output, expected);
  }
});

test("staging requires explicit mode and separate provider opt-in", () => {
  for (const flags of [[], ["--with-openrouter"], ["--preflight-only","--write-fixtures"]]) {
    assert.match(run(flags, "ok").output, /Stopped before network access/);
  }
});

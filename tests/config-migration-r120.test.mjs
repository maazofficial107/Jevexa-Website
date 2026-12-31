import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Spec D r120: S-07 .gitattributes, S-13 CSP hash dedupe (_headers side;
// worker.js side is Specialist A — the r98j equality test proves the match
// once both land), S-01/S-15 config pins + env inventory, S-04/C-05
// migration repair (static SQL checks; migration stays PREPARED, NOT
// APPLIED behind the fresh-backup gate), S-12/S-14 documentation.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
// r150: hash rotated — admin.html inline config embeds the asset version.
const DUP_HASH = "'sha256-/t8vuU5oyKlfbuJLRa+pqdWF+0RORahocZe22yFg2LE='";

test("S-07 .gitattributes pins LF, CRLF only for Windows scripts, binaries marked", () => {
  const ga = read(".gitattributes");
  assert.match(ga, /^\* text=auto eol=lf$/m);
  assert.match(ga, /^\*\.cmd text eol=crlf$/m);
  for (const ext of ["png", "jpg", "webp", "ico", "mp4", "woff2", "pdf", "zip"])
    assert.match(ga, new RegExp(`^\\*\\.${ext} binary$`, "m"), `${ext} must be binary`);
  assert.match(ga, /NO renormalize/, "must warn against whole-repo renormalize churn");
});

test("S-13 _headers CSP has no duplicate hash tokens in any policy line", () => {
  const headers = read("_headers");
  const policyLines = headers.split("\n").filter((l) => /Content-Security-Policy/.test(l));
  assert.ok(policyLines.length >= 4, "enforcing + report-only, script + style lines");
  for (const line of policyLines) {
    const hashes = [...line.matchAll(/'sha256-[^']+'/g)].map((m) => m[0]);
    assert.equal(new Set(hashes).size, hashes.length,
      `duplicate CSP hash in: ${line.slice(0, 80)}...`);
  }
  // The formerly duplicated hash survives exactly once per script policy.
  const scriptLines = policyLines.filter((l) => l.includes("script-src "));
  assert.equal(scriptLines.length, 2);
  for (const line of scriptLines)
    assert.equal(line.split(DUP_HASH).length - 1, 1, "deduped hash present once");
});

test("S-01 wrangler pins AAL2 enforce (non-secret), keep_vars on, image flag absent=OFF", () => {
  const raw = read("wrangler.jsonc");
  // JSONC: strip // comments outside strings well enough for this file.
  const json = raw.replace(/^\s*\/\/.*$/gm, "");
  const cfg = JSON.parse(json);
  assert.equal(cfg.keep_vars, true, "dashboard values still win over repo pins");
  assert.equal(cfg.vars.JEVEXA_ADMIN_REQUIRE_AAL2, "enforce");
  assert.ok(!("IMAGE_GENERATION_ENABLED" in cfg.vars),
    "image generation must stay OFF (absent from wrangler vars)");
  assert.ok(!("IMAGE_GENERATION_KILL_SWITCH" in cfg.vars));
  // No secret-looking values in wrangler vars.
  assert.doesNotMatch(raw, /(sk-|sb_secret_|whsec_|AIza|gsk_)[A-Za-z0-9]/);
});

test("S-15/S-12 env examples: 50-name inventory, email flag OFF, sender decision documented", () => {
  for (const file of [".env.example", ".dev.vars.example"]) {
    const text = read(file);
    assert.match(text, /50 names/, `${file} count claim`);
    assert.match(text, /4 bindings \+ 12 secrets \+ 21 vars \+ 13 dashboard-only/);
    assert.match(text, /^EMAIL_NOTIFICATIONS_ENABLED=false$/m,
      `${file} must inventory the email flag, default OFF`);
    assert.match(text, /S-12 sender decision/, `${file} documents sender override`);
    assert.match(text, /pinned "enforce" in wrangler\.jsonc/, `${file} AAL2 pin note`);
    assert.doesNotMatch(text, /^JEVEXA_ADMIN_REQUIRE_AAL2=/m,
      `${file} must not assign dashboard-only AAL2 locally`);
    assert.doesNotMatch(text, /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/,
      `${file} must carry no email address`);
  }
});

const MIG = "supabase/migrations/20261229210000_username_uniqueness_and_chat_tombstones.sql";
const ROLLBACK = "supabase/migrations/20261229210000_username_uniqueness_and_chat_tombstones.rollback.sql";

test("S-04/C-05 migration stays PREPARED NOT APPLIED behind backup gate", () => {
  const sql = read(MIG);
  assert.match(sql, /PREPARED, NOT APPLIED/);
  assert.match(sql, /Fresh manual backup/);
  assert.match(sql, /No backup = do not apply/);
  assert.match(sql, /begin;/);
  assert.match(sql, /commit;/);
  assert.match(sql, /insert into public\.applied_migrations/);
  assert.match(sql, /on conflict \(version\) do nothing/);
});

test("S-04 username constraint is idempotent (re-run safe)", () => {
  const sql = read(MIG);
  assert.match(sql, /add column if not exists username text/);
  // Guarded constraint add: existence check before ADD CONSTRAINT.
  assert.match(sql, /pg_constraint[\s\S]*profiles_username_format[\s\S]*add constraint profiles_username_format/);
  assert.equal((sql.match(/add constraint profiles_username_format/g) || []).length, 1,
    "exactly one (guarded) ADD CONSTRAINT");
  assert.doesNotMatch(sql, /^alter table public\.profiles\n\s+add constraint/m,
    "unguarded top-level ADD CONSTRAINT would error on re-run");
  assert.match(sql, /create unique index if not exists profiles_username_unique\s+on public\.profiles \(lower\(username\)\)/);
});

test("C-05 tombstone + watermark schema complete with RLS and service-role-only grants", () => {
  const sql = read(MIG);
  for (const table of ["chat_tombstones", "memory_tombstones", "deletion_watermarks"]) {
    assert.match(sql, new RegExp(`create table if not exists public\\.${table}`), table);
    assert.match(sql, new RegExp(`alter table public\\.${table} enable row level security`), table);
    assert.match(sql, new RegExp(`revoke all on table public\\.${table}\\s+from public, anon, authenticated`), table);
    assert.match(sql, new RegExp(`grant select, insert, update, delete\\s+on table public\\.${table} to service_role`), table);
  }
  assert.match(sql, /primary key \(user_id, session_id\)/);
  assert.match(sql, /primary key \(user_id, memory_id\)/);
  assert.match(sql, /scope text not null check \(scope in \('chat', 'memory'\)\)/);
  assert.match(sql, /cleared_at timestamptz not null/);
  assert.match(sql, /primary key \(user_id, scope\)/);
  assert.equal((sql.match(/references auth\.users\(id\) on delete cascade/g) || []).length, 3,
    "all three tables cascade on account deletion");
  assert.doesNotMatch(sql, /create policy/i, "no client policies: service-role only");
  // Additive only: no destructive statements in the forward migration.
  assert.doesNotMatch(sql, /^\s*(drop|delete|truncate)\b/im);
});

test("C-05 rollback is exact and removes every forward object + ledger row", () => {
  const sql = read(ROLLBACK);
  for (const table of ["deletion_watermarks", "memory_tombstones", "chat_tombstones"])
    assert.match(sql, new RegExp(`drop table if exists public\\.${table}`), table);
  assert.match(sql, /drop index if exists public\.profiles_username_unique/);
  assert.match(sql, /drop constraint if exists profiles_username_format/);
  assert.match(sql, /drop column if exists username/);
  assert.match(sql, /delete from public\.applied_migrations where version = '20261229210000'/);
  assert.match(sql, /PREPARED, NOT APPLIED/);
});

test("S-14 privacy wording separates 2-day Supabase hashes from 90-day D1 rows", () => {
  const html = read("privacy-policy.html");
  assert.match(html, /Supabase daily-session hashes are purged after 2 days/);
  assert.match(html, /D1 archive rows above are retained for up to 90 days and their pseudonymous rotating session hash is removed after 2 days/);
  assert.match(html, /separate Supabase daily-session uniqueness hashes are pruned after <strong>2 days<\/strong>/);
});

test("S-12/S-14 decisions documented, attachment cleanup flagged owner-pending", () => {
  const doc = read("docs/config-retention-decisions-r120.md");
  assert.match(doc, /S-12 — Support sender override/);
  assert.match(doc, /OWNER DECISION PENDING/);
  assert.match(doc, /dry-run only/);
  assert.match(doc, /do not claim in any\s+copy that attachments are deleted/);
});

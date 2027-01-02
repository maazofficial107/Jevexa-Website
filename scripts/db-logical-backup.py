#!/usr/bin/env python3
"""JEVEXA production logical backup via the authorised Supabase connector.

Exports every public-schema base table (data + catalog schema: columns,
policies, constraints, indexes, triggers, grants, default privileges,
function definitions) to one JSON file. This is the established
pre-migration backup method (Supabase Free has no automatic backups/PITR).

Caveats: NOT pg_dump/PITR. Public schema only; no auth.users rows, no
secrets. Per-table sequential reads, not one transactional snapshot, so
run it in a quiet period immediately before a migration. The output
contains user data: keep it outside the repo, chmod 600, never commit it.

Usage:
  python3 scripts/db-logical-backup.py --purpose "pre-migration-#48" \
      --out ~/workspace/goals/<goal>/hidden_files/jevexa-prod-logical-backup-pre48.json

Prints counts, byte size and SHA-256 only (no row data).
"""
import argparse
import datetime
import hashlib
import json
import os
import re
import subprocess
import sys

CLIENT = os.path.expanduser(
    "~/workspace/custom-connectors/custom.supabase/bin/client.py")
PROJECT = "byopcuspgnhwsrmsxqvm"  # JEVEXA production (ACTIVE_HEALTHY)


def sql(query):
    args = {"project_id": PROJECT, "query": query}
    with open("/tmp/sb-backup-args.json", "w") as f:
        json.dump(args, f)
    out = subprocess.check_output(
        ["python3", CLIENT, "call-tool", "--name", "execute_sql",
         "--arguments-file", "/tmp/sb-backup-args.json"], text=True)
    d = json.loads(out)
    text = d["content"][0]["text"]
    try:
        inner = json.loads(text)
        if isinstance(inner, dict) and "result" in inner:
            text = inner["result"]
    except Exception:
        pass
    m = re.search(r"<untrusted-data-[^>]+>\n(.*)\n</untrusted-data-", text, re.S)
    if not m:
        raise RuntimeError(f"unparseable SQL result: {text[:300]}")
    return json.loads(m.group(1))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--purpose", required=True)
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    out_path = os.path.expanduser(a.out)
    if "/jevexa-ultramax-fix" in out_path or out_path.endswith(".sql"):
        sys.exit("refusing to write backup data inside the repo clone")

    tables = [r["table_name"] for r in sql(
        "select table_name from information_schema.tables "
        "where table_schema='public' and table_type='BASE TABLE' "
        "order by table_name;")]
    schema = {
        "columns": sql(
            "select table_name, column_name, data_type, is_nullable, "
            "column_default from information_schema.columns "
            "where table_schema='public' order by table_name, ordinal_position;"),
        "policies": sql(
            "select schemaname, tablename, policyname, cmd, roles::text as roles, "
            "qual, with_check from pg_policies where schemaname='public' "
            "order by tablename, policyname;"),
        "constraints": sql(
            "select conrelid::regclass::text as tbl, conname, contype, "
            "pg_get_constraintdef(oid) as def from pg_constraint "
            "where connamespace='public'::regnamespace order by 1, 2;"),
        "indexes": sql(
            "select tablename, indexname, indexdef from pg_indexes "
            "where schemaname='public' order by tablename, indexname;"),
        "triggers": sql(
            "select event_object_table as tbl, trigger_name, action_timing, "
            "event_manipulation from information_schema.triggers "
            "where trigger_schema='public' order by 1, 2, 4;"),
        "table_grants": sql(
            "select table_name, grantee, privilege_type "
            "from information_schema.role_table_grants "
            "where table_schema='public' order by 1, 2, 3;"),
        "column_grants": sql(
            "select table_name, column_name, grantee, privilege_type "
            "from information_schema.column_privileges "
            "where table_schema='public' order by 1, 2, 3, 4;"),
        "default_privileges": sql(
            "select pg_get_userbyid(defaclrole) as owner_role, "
            "defaclnamespace::regnamespace::text as ns, defaclobjtype, "
            "defaclacl::text as acl from pg_default_acl order by 1, 2, 3;"),
        "functions": sql(
            "select proname, pg_get_function_identity_arguments(oid) as args, "
            "proconfig::text as cfg, pg_get_functiondef(oid) as def "
            "from pg_proc where pronamespace='public'::regnamespace "
            "order by proname, args;"),
        "rls": sql(
            "select relname, relrowsecurity from pg_class "
            "where relnamespace='public'::regnamespace and relkind='r' "
            "order by relname;"),
    }
    data, counts = {}, {}
    for t in tables:
        rows = sql(
            f'select coalesce(json_agg(x), \'[]\'::json) as rows '
            f'from (select * from public."{t}") x;')
        table_rows = (rows[0]["rows"] if rows and isinstance(rows[0], dict)
                      and "rows" in rows[0] else rows)
        data[t] = table_rows
        counts[t] = len(table_rows)
        print(t, counts[t])

    backup = {
        "backup_meta": {
            "created_at_utc": datetime.datetime.now(
                datetime.timezone.utc).isoformat(),
            "project": "JEVEXA production (byopcuspgnhwsrmsxqvm)",
            "purpose": a.purpose,
            "method": "logical export via authorised Supabase connector "
                      "execute_sql, per-table sequential reads",
            "caveats": "Not pg_dump/PITR; public schema only; no "
                       "auth.users/secrets; sequential reads, not a single "
                       "transactional snapshot; Supabase Free has no "
                       "automatic backups",
            "table_count": len(tables),
            "row_count": sum(counts.values()),
        },
        "schema": schema,
        "data": data,
        "counts": counts,
    }
    blob = json.dumps(backup, ensure_ascii=False, default=str).encode()
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    with open(out_path, "wb") as f:
        f.write(blob)
    os.chmod(out_path, 0o600)
    print("path:", out_path)
    print("bytes:", len(blob))
    print("sha256:", hashlib.sha256(blob).hexdigest())
    print("tables:", len(tables), "rows:", sum(counts.values()))


if __name__ == "__main__":
    main()

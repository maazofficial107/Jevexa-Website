"""Run independent PostgreSQL sessions against a new, private local cluster."""

import argparse
import csv
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
import tempfile
import time
from uuid import uuid4


ROOT = Path(__file__).resolve().parents[1]
SQL = ROOT / "supabase"


def credit_fixture():
    # Import the actual wallet schema and RPC definitions without running setup
    # for unrelated services, cleaning historical rows, or provisioning billing.
    source = (SQL / "credit_system_migration.sql").read_text(encoding="utf-8")
    parts = []
    for table in ("user_credits", "credit_transactions", "jevexa_service_pricing", "credit_reservations"):
        start = source.index(f"create table if not exists public.{table} (")
        parts.append(source[start:source.index("\n);", start) + 3])
    start = source.index("alter table public.credit_transactions")
    parts.append(source[start:source.index("create table if not exists public.credit_reservations", start)])
    for operation in ("quote", "reserve", "settle", "release", "adjust"):
        start = source.index(f"create or replace function public.jevexa_credit_{operation}(")
        parts.append(source[start:source.index("\n$$;", start) + 4])
    start = source.index("create or replace function public.jevexa_reject_credit_ledger_mutation()")
    parts.append(source[start:source.index("create or replace function public.jevexa_credit_quote", start)])
    start = source.index("revoke all on function public.jevexa_reject_credit_ledger_mutation()")
    parts.append(source[start:source.index("do $$", start)])
    start = source.index("alter table public.user_credits enable row level security;")
    parts.append(source[start:source.index("alter table public.billing_orders enable", start)])
    start = source.index('create policy "Users read own credits"')
    parts.append(source[start:source.index('drop policy if exists "Users read own billing', start)])
    parts.append("grant select on public.user_credits, public.credit_transactions, "
                 "public.credit_reservations to authenticated;")
    signup = (SQL / "complete_credit_and_saas_schema.sql").read_text(encoding="utf-8")
    # Start with the legacy server grant observed in staging.
    parts.append("grant select on public.jevexa_service_pricing to service_role;")
    start = signup.index("create or replace function public.handle_new_jevexa_user()")
    parts.append(signup[start:signup.index("-- Backfill", start)])
    return "\n".join(parts)


def replay_inspection(sql, inspection, scaffold, catalog, grants, workspaces, rates):
    # Input rows are only compared as data, never interpolated into SQL.
    with inspection.open("r", encoding="utf-8-sig", newline="") as file:
        rows = list(csv.reader(file))
    assert rows[0] == ["kind", "object_name", "result"]
    expected = sorted("|".join(row) for row in rows[1:])
    assert len(expected) == len({tuple(row[:2]) for row in rows[1:]}) == 33

    def body(source):
        assert source.count("begin;") == source.count("rollback;") == 1
        assert "commit;" not in source.lower()
        return source.split("begin;", 1)[1].split("rollback;", 1)[0]

    # Exercise the exact three proposed repairs together. Simulate permissive
    # defaults for NEW tables and require the plan to narrow them explicitly.
    a, b, lead, sequence, usage = [str(uuid4()) for _ in range(5)]
    snapshot = """
        select jsonb_build_array(
          (select jsonb_agg(to_jsonb(t) order by id) from auth.users t),
          (select jsonb_agg(to_jsonb(t) order by user_id) from user_credits t),
          (select jsonb_agg(to_jsonb(t) order by id) from credit_transactions t),
          (select jsonb_agg(to_jsonb(t) order by id) from credit_reservations t));
    """
    before = scaffold + f"""
        insert into auth.users values ('{a}','a@example.test','{{}}'),('{b}','b@example.test','{{}}');
        do $$ begin
          perform jevexa_credit_reserve('{a}','{usage}','ai_chat',1000);
          perform jevexa_credit_release('{a}','{usage}');
        end $$;
        alter default privileges in schema public grant all on tables to anon,authenticated,service_role;
    """
    # Chat upserts need the signed-in owner. Other writes are via the Worker.
    fixtures = f"""
        set local role service_role;
        insert into user_memories(user_id,content) values ('{a}','private');
        insert into support_tickets(user_id,subject,message) values ('{a}','probe','private');
        insert into team_members(workspace_user_id,name,email) values ('{a}','test','m@example.test');
        insert into crm_leads(id,user_id,name) values ('{lead}','{a}','test');
        insert into outreach_sequences(id,user_id,lead_id) values ('{sequence}','{a}','{lead}');
        select jevexa_mark_outreach_sent('{a}','{sequence}','{lead}');
        select jevexa_mark_outreach_sent('{a}','{sequence}','{lead}');
        select jevexa_mark_outreach_sent('{b}','{sequence}','{lead}');
        set constraints all immediate;
        do $$ begin
          begin
            insert into crm_activities(user_id,lead_id,description) values ('{b}','{lead}','probe');
            raise exception 'Activity ownership check failed';
          exception when foreign_key_violation then null; end;
          begin
            insert into outreach_sequences(user_id,lead_id) values ('{b}','{lead}');
            raise exception 'Sequence ownership check failed';
          exception when foreign_key_violation then null; end;
        end $$;
        reset role;
        set local role authenticated;
        set local request.jwt.claim.sub='{a}';
        insert into chat_sessions(id,user_id) values ('private','{a}')
          on conflict (id) do update set title=excluded.title;
    """
    tables = ["chat_sessions", "user_memories", "support_tickets", "team_members",
              "crm_leads", "crm_activities", "outreach_sequences"]
    visibility = "select current_user || ':' || " + "||','||".join(f"(select count(*) from {t})" for t in tables) + ";"
    isolation = f"""
        set local request.jwt.claim.sub='{b}';
        do $$ begin
          begin
            insert into chat_sessions(id,user_id) values ('private','{b}')
              on conflict (id) do update set user_id=excluded.user_id;
            raise exception 'Chat takeover was allowed';
          exception when insufficient_privilege then null; end;
        end $$;
    """
    acl = """
        select bool_and(
          not has_table_privilege('anon', oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES')
          and not has_table_privilege('authenticated',oid,'TRUNCATE,REFERENCES,TRIGGER')
          and not has_table_privilege('service_role',oid,'TRUNCATE,REFERENCES,TRIGGER')
          and has_table_privilege('authenticated',oid,'INSERT')=(relname='chat_sessions')
          and has_table_privilege('authenticated',oid,'UPDATE')=(relname='chat_sessions')
          and has_table_privilege('authenticated',oid,'DELETE')=(relname='outreach_sequences'))
        from pg_class where relnamespace='public'::regnamespace and relname in
        ('chat_sessions','user_memories','support_tickets','team_members','crm_leads','crm_activities','outreach_sequences');
    """
    output = sql("\n".join([before, catalog, snapshot, body(grants), body(workspaces), body(rates),
                             snapshot, catalog, acl, fixtures, visibility, isolation, visibility, "rollback;"])).splitlines()
    assert sorted(output[:33]) == expected, "The input CSV no longer matches the modeled staging state"
    assert output[33] == output[35] and output[34] == "t", "Credit access or snapshot mismatch"
    assert sorted(output[36:69]) == sorted(row.rsplit("|", 1)[0] + "|ok" for row in expected)
    assert output[69:] == ["t", "t", "t", "f", "authenticated:1,1,1,1,1,1,1",
                          "authenticated:0,0,0,0,0,0,0"], output[69:]
    assert sql("select count(*) from auth.users; select to_regclass('public.chat_sessions') is null;") == "0\nt"
    print("PASS all 33 CSV entries reproduced, 33/33 repaired locally, unchanged fixture snapshots and rollback")
    print("PASS seven owner-only reads, anonymous and client permissions, chat takeover denial, both FKs and RPC replay")


def verify(bin_dir, root, inspection=None):
    def executable(name):
        return str(bin_dir / (name + ".exe" if os.name == "nt" else name))

    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]

    # Never inherit an existing PostgreSQL destination, user or service file.
    env = {k: v for k, v in os.environ.items() if not k.upper().startswith("PG")}
    env.update(PGHOST="127.0.0.1", PGPORT=str(port), PGUSER="fixture_owner",
               PGDATABASE="postgres", PGPASSWORD=secrets.token_urlsafe(32),
               PGOPTIONS="-c statement_timeout=20000", PGCONNECT_TIMEOUT="5")
    data = root / "data"
    password_file = root / "init-password"
    with open(os.open(password_file, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as file:
        file.write(env["PGPASSWORD"] + "\n")
    try:
        subprocess.run([executable("initdb"), "-D", str(data), "-U", env["PGUSER"],
                        "-A", "scram-sha-256", "-E", "UTF8", "--no-locale", f"--pwfile={password_file}"],
                       env=env, stdout=subprocess.DEVNULL, check=True)
    finally:
        password_file.unlink()
    control = [executable("pg_ctl"), "-D", str(data), "-w"]
    subprocess.run([*control, "-l", str(root / "postgres.log"), "-o", f"-h 127.0.0.1 -p {port}", "start"],
                   env=env, stdout=subprocess.DEVNULL, check=True)
    cli = [executable("psql"), "-X", "-qAt", "-w", "-v", "ON_ERROR_STOP=1"]

    def sql(statement):
        result = subprocess.run(cli, input=statement, env=env, capture_output=True, text=True, timeout=30)
        if result.returncode:
            raise RuntimeError(result.stderr)
        return result.stdout.strip()

    def race(lock, statements):
        # Observe all contenders blocked on a real lock before releasing it.
        label = "jevexa_" + uuid4().hex
        procs = []
        holder = subprocess.Popen(cli, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, env=env)
        try:
            if holder.stdin is None or holder.stdout is None:
                raise RuntimeError("PostgreSQL lock coordinator needs both input and output pipes")
            holder.stdin.write(f"begin;\n{lock};\n\\echo ready\n")
            holder.stdin.flush()
            while (line := holder.stdout.readline()) and line.strip() != "ready":
                pass
            assert line, "coordinator failed before taking the row lock"
            for query in statements:
                procs.append(subprocess.Popen([*cli, "-c", query], env={**env, "PGAPPNAME": label},
                                              stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True))
            deadline = time.monotonic() + 10
            while int(sql(f"select count(*) from pg_stat_activity where application_name='{label}' "
                          "and cardinality(pg_blocking_pids(pid)) > 0;")) != len(procs):
                if time.monotonic() >= deadline or any(proc.poll() is not None for proc in procs):
                    raise RuntimeError("expected independent waiting sessions did not form")
                time.sleep(.05)
            holder.communicate("commit;\n", timeout=10)
            assert holder.returncode == 0
            results = []
            for proc in procs:
                out, err = proc.communicate(timeout=25)
                results.append((proc.returncode, out.strip(), err.strip()))
            return results
        finally:
            for proc in [holder, *procs]:
                if proc.poll() is None:
                    proc.kill()
                    proc.wait()

    try:
        assert Path(sql("show data_directory;")).resolve() == data.resolve()
        assert sql("show transaction_isolation;") == "read committed"
        print("PostgreSQL", sql("show server_version;"), "on a fresh loopback cluster", flush=True)
        sql("create schema auth; create role anon; create role authenticated; create role service_role bypassrls;"
            "create table auth.users(id uuid primary key, email text, raw_user_meta_data jsonb);"
            "create function auth.uid() returns uuid language sql as "
            "$$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;"
            "grant usage on schema auth to authenticated;")
        sql(credit_fixture())
        # Model only the legacy argument count. The remote procedure body is unknown.
        rates = Path(__file__).with_name("rehearse-staging-rates.sql").read_text(encoding="utf-8")
        assert rates.strip().endswith("rollback;")
        scaffold = """
        begin;
        alter function public.jevexa_credit_settle(uuid,uuid,integer,integer,jsonb)
          rename to fixture_current_settle;
        create function public.jevexa_credit_settle(p_user_id uuid, p_request_id uuid, p_usage_tokens integer)
          returns jsonb language sql as $$select '{"legacy_signature":true}'::jsonb$$;
        revoke all on function public.jevexa_credit_settle(uuid,uuid,integer) from public, anon, authenticated;
        grant execute on function public.jevexa_credit_settle(uuid,uuid,integer) to service_role;
        insert into public.jevexa_service_pricing(service_key,display_name,integration_status,credits_per_1000_tokens,enabled)
          values ('ai_chat','Legacy','available',1,true);
        """
        fixture_id, usage_id = str(uuid4()), str(uuid4())
        assertions = f"""
        insert into auth.users values ('{fixture_id}','probe@example.test','{{}}');
        select count(*) from jevexa_service_pricing where enabled;
        select has_function_privilege('authenticated',
          'public.jevexa_credit_settle(uuid,uuid,integer,integer,jsonb)', 'execute');
        set local role service_role;
        select jevexa_credit_settle('{fixture_id}','{usage_id}',1000)->>'legacy_signature';
        select jevexa_credit_reserve('{fixture_id}','{usage_id}','ai_chat',50000)->>'reserved_credits';
        select jevexa_credit_settle('{fixture_id}','{usage_id}',1000,2,'{{}}')->>'total_charged_credits';
        select jevexa_credit_settle('{fixture_id}','{usage_id}',1000,2,'{{}}')->>'duplicate';
        reset role;
        select sum(amount) from credit_transactions where user_id='{fixture_id}';
        rollback;
        """
        run_rates = rates.replace("begin;", scaffold, 1).replace("rollback;", assertions)
        assert sql(run_rates).splitlines() == ["12", "f", "true", "1", "3", "true", "97"]
        assert sql("select count(*) from jevexa_service_pricing; select count(*) from auth.users;") == "0\n0"
        print("PASS 12 rates, distinct legacy and extended SQL calls, single surcharge, rollback with no data")
        check = Path(__file__).with_name("verify-staging-schema.sql").read_text(encoding="utf-8")
        missing_reads = [line for line in sql(check).splitlines() if line.endswith("|missing server access")]
        assert len(missing_reads) == 3, missing_reads
        grants = Path(__file__).with_name("rehearse-staging-credit-access.sql").read_text(encoding="utf-8")
        assert grants.strip().endswith("rollback;") and sql(grants) == "t"
        assert all(line in sql(check).splitlines() for line in missing_reads)
        # Retain the grants only in this disposable local cluster for subsequent checks.
        sql(grants.replace("rollback;", "commit;"))
        print("PASS reproduced three server SELECT denials, proved scoped grants and verified rollback")
        rehearsal = Path(__file__).with_name("rehearse-staging-workspaces.sql").read_text(encoding="utf-8")
        assert rehearsal.strip().endswith("rollback;")
        inspect = check.split("begin transaction read only;", 1)[1].split("commit;", 1)[0]
        if inspection:
            # Earlier tests retained server SELECT locally. Model the three absent
            # grants inside the rolled-back fixture only.
            baseline = scaffold + """
            revoke select on user_credits,credit_transactions,credit_reservations from service_role;
            """
            replay_inspection(sql, inspection, baseline, inspect, grants, rehearsal, rates)
        rows = sql(rehearsal.replace("rollback;", inspect + "\nrollback;")).splitlines()
        assert len(rows) == 33 and all(row.endswith("|ok") for row in rows), rows
        assert len([row for row in sql(check).splitlines() if row.startswith("table|") and row.endswith("|missing")]) == 7
        sql((SQL / "chat_sessions_migration.sql").read_text(encoding="utf-8"))
        conflict = subprocess.run(cli, env=env, text=True, capture_output=True, timeout=20, input=rehearsal)
        assert conflict.returncode and "Existing workspace object" in conflict.stderr
        print("PASS seven-workspace rehearsal, 33 catalog results, rollback and refusal on existing table")
        for schema in ("user_memories_migration.sql", "support_tickets_migration.sql"):
            sql((SQL / schema).read_text(encoding="utf-8"))
        before = sql(check).splitlines()
        assert "access|chat_sessions|missing client read" in before
        assert "access|user_memories|missing server access" in before
        assert "table|team_members|missing" in before
        print("PASS catalog detects missing tables and default-dependent chat and memory grants")
        for schema in ("crm_and_outreach.sql", "team_management.sql", "workspace_integrity.sql"):
            sql((SQL / "migrations" / schema).read_text(encoding="utf-8"))
        access = (SQL / "migrations" / "workspace_access.sql").read_text(encoding="utf-8")
        sql(access)
        sql(access)
        catalog = sql(check).splitlines()
        assert len(catalog) == 33
        for row in catalog:
            assert row.endswith("|ok") or (row.startswith("foreign key|") and row.endswith("|new writes only")), row
        print("PASS read-only catalog for 11 tables, 11 access checks, 6 function grants, 3 triggers and 2 owner constraints")
        owner, lead, seq = [str(uuid4()) for _ in range(3)]
        sql(f"insert into auth.users values ('{owner}','owner@example.test','{{}}');"
            "insert into jevexa_service_pricing(service_key,display_name,integration_status,credits_per_1000_tokens,enabled)"
            " values ('content_generation','Content','available',1,true);"
            f"insert into crm_leads(id,user_id,name) values ('{lead}','{owner}','Fixture');"
            f"insert into outreach_sequences(id,user_id) values ('{seq}','{owner}');")
        assert sql("select balance from user_credits;") == "100"
        assert sql("select amount from credit_transactions where type='welcome' "
                   f"and reference='signup:{owner}';") == "100"
        assert sql("select count(*) from pg_proc where pronamespace='public'::regnamespace "
                   "and proname in ('jevexa_credit_quote','jevexa_credit_reserve','jevexa_credit_settle',"
                   "'jevexa_credit_release','jevexa_credit_adjust') "
                   "and has_function_privilege('service_role',oid,'execute') "
                   "and not has_function_privilege('authenticated',oid,'execute') "
                   "and not has_function_privilege('anon',oid,'execute');") == "5"
        print("PASS signup wallet, unique welcome entry and privileges for five credit RPCs")
        member = f"insert into team_members(workspace_user_id,name,email) values ('{owner}','Member',"
        sql(member + "'first@example.test');")
        seats = race(f"select id from auth.users where id='{owner}' for update",
                     [member + f"'member{i}@example.test')" for i in range(3)])
        assert sum(rc == 0 for rc, _, _ in seats) == 1, seats
        assert sum(rc != 0 and "workspace_seat_limit" in err for rc, _, err in seats) == 2, seats
        assert sql("select count(*) from team_members;") == "2"
        print("PASS last seat: 3 blocked inserts, 1 committed, 2 rejected")

        sent = f"select jevexa_mark_outreach_sent('{owner}','{seq}','{lead}')"
        results = race(f"select id from outreach_sequences where id='{seq}' for update", [sent] * 3)
        assert all(rc == 0 and out == "t" for rc, out, _ in results), results
        assert sql("select count(*) from crm_activities where type='email_sent';") == "1"
        assert sql("select status from outreach_sequences;") == "Sent"
        assert sql("select stage from crm_leads where next_followup_at is not null;") == "Contacted"
        print("PASS outreach: 3 concurrent acknowledgments, 1 activity and a recorded follow-up")

        wallet = f"select user_id from user_credits where user_id='{owner}' for update"
        ids = [str(uuid4()) for _ in range(3)]
        def reserve(request_id):
            return f"select jevexa_credit_reserve('{owner}','{request_id}','content_generation',50000)"

        def rpc_race(statements):
            results = race(wallet, statements)
            assert all(rc == 0 for rc, _, _ in results), results
            return [json.loads(out) for _, out, _ in results]

        held = rpc_race([reserve(rid) for rid in ids])
        accepted = [rid for rid, res in zip(ids, held) if res.get("reserved_credits") == 50]
        assert len(accepted) == 2 and sum(r.get("error") == "insufficient_credits" for r in held) == 1
        assert sql("select balance from user_credits;") == "0"
        settle = f"select jevexa_credit_settle('{owner}','{accepted[0]}',1000)"
        release = f"select jevexa_credit_release('{owner}','{accepted[1]}')"
        for outcomes in (rpc_race([settle] * 3), rpc_race([release] * 3)):
            assert all(r["ok"] for r in outcomes) and sum(r["duplicate"] for r in outcomes) == 2
        assert sql("select count(*)||','||sum(amount) from credit_transactions;") == "2,99"
        assert sql("select balance from user_credits;") == "99"
        duplicate = str(uuid4())
        replay = rpc_race([reserve(duplicate)] * 3)
        assert all(r["ok"] for r in replay) and sum(r["duplicate"] for r in replay) == 2
        assert sql("select balance from user_credits;") == "49"
        assert sql(f"select count(*) from credit_reservations where request_id='{duplicate}';") == "1"
        sql(f"select jevexa_credit_release('{owner}','{duplicate}');")
        assert sql("select balance from user_credits;") == "99"
        print("PASS wallet: overspend prevented, duplicate reserve/settle/release apply once, ledger balances")
        refund = f"select jevexa_credit_adjust('{owner}','{uuid4()}',1,'refund','fixture',null)"
        refunds = rpc_race([refund] * 3)
        assert all(r["ok"] for r in refunds) and sum(r["duplicate"] for r in refunds) == 2
        assert sql("select balance from user_credits;") == "100"
        assert sql("select count(*)||','||sum(amount) from credit_transactions;") == "3,100"
        print("PASS three simultaneous adjustments, one refund and matching wallet and ledger")
        # Exercise the immutable trigger with a no-op update in a rolled-back transaction.
        immutable = subprocess.run(cli, env=env, text=True, capture_output=True, timeout=20,
                                   input="begin; update credit_transactions set amount=amount; rollback;")
        assert immutable.returncode and "Credit ledger entries cannot be changed or deleted" in immutable.stderr

        second = str(uuid4())
        sql(f"insert into auth.users values ('{second}','other@example.test','{{}}');"
            f"insert into chat_sessions(id,user_id) values ('chat-a','{owner}'),('chat-b','{second}');")
        def visible(user):
            return sql(f"begin; set local role authenticated; set local request.jwt.claim.sub='{user}';"
                       "select id from chat_sessions; select count(*) from crm_leads;"
                       "select count(*) from outreach_sequences; rollback;").splitlines()
        assert visible(owner) == ["chat-a", "1", "1"]
        assert visible(second) == ["chat-b", "0", "0"]
        print("PASS ledger immutability and two-owner chat, CRM and outreach RLS reads")

        def denied(statement, reason):
            result = subprocess.run(cli, env=env, text=True, capture_output=True, timeout=20,
                                    input=f"begin; {statement}; set constraints all immediate; rollback;")
            assert result.returncode and reason in result.stderr, (reason, result.stderr)

        as_second = f"set local role authenticated; set local request.jwt.claim.sub='{second}';"
        sql(f"insert into user_memories(user_id,content) values ('{owner}','Private test note');"
            f"insert into support_tickets(user_id,subject,message) values ('{owner}','Fixture','Local test only');")
        for identity, count in ((owner, "1"), (second, "0")):
            assert sql(f"begin; set local role authenticated; set local request.jwt.claim.sub='{identity}';"
                       "select count(*) from user_memories; select count(*) from support_tickets;"
                       "rollback;").splitlines() == [count, count]
        denied(as_second + f"insert into user_memories(user_id, content) values ('{owner}','test')", "permission denied")
        denied(as_second + f"insert into user_memories(user_id, content) values ('{second}','test')", "permission denied")
        denied(as_second + f"insert into team_members(workspace_user_id,name,email) values ('{second}','Test','t@example.test')", "permission denied")
        assert sql(f"begin; {as_second} insert into chat_sessions(id,user_id,title) values ('chat-b','{second}','Updated') "
                   "on conflict(id) do update set title=excluded.title returning title; rollback;") == "Updated"
        assert sql(f"begin; set local role service_role; insert into user_memories(user_id,content) "
                   f"values ('{second}','probe') returning content; rollback;") == "probe"
        print("PASS signed-in chat upsert, server memory creation and denied client memory and roster writes")
        denied(as_second + "insert into support_tickets(subject,message) values ('Fixture','test')", "permission denied")
        print("PASS private memory and support-ticket visibility, cross-owner and direct ticket writes denied")
        assert sql(f"begin; {as_second} select user_id from user_credits; "
                   "select user_id from credit_transactions; select count(*) from credit_reservations; "
                   "rollback;").splitlines() == [second, second, "0"]
        denied(as_second + "update user_credits set balance=balance", "permission denied")
        print("PASS wallet, ledger and reservation isolation and denied client wallet update")
        denied(as_second + f"insert into chat_sessions(id,user_id) values ('chat-a','{second}') "
               "on conflict (id) do update set user_id=excluded.user_id", "row-level security")
        denied(as_second + sent, "permission denied")
        # Even a table owner must respect both owner/lead foreign keys.
        denied("insert into crm_activities(user_id,lead_id,type,description) "
               f"values ('{second}','{lead}','email_sent','fixture')", "activity_owned_lead")
        denied("insert into outreach_sequences(id,user_id,lead_id) "
               f"values ('{uuid4()}','{second}','{lead}')", "sequence_owned_lead")
        assert visible(owner) == ["chat-a", "1", "1"]
        assert visible(second) == ["chat-b", "0", "0"]
        print("PASS denied chat takeover, client outreach RPC and both cross-owner lead links")

        # Settlement stores the base and the applied surcharge separately. Verify the
        # total against the ledger even when three clients retry the same settlement.
        surcharge_id = str(uuid4())
        assert json.loads(sql(reserve(surcharge_id)))["ok"]
        charge = f"select jevexa_credit_settle('{owner}','{surcharge_id}',1000,2,'{{}}'::jsonb)"
        settled = rpc_race([charge] * 3)
        assert sum(r["duplicate"] for r in settled) == 2
        assert all(r["total_charged_credits"] == 3 for r in settled)
        assert sql("select charged_credits + (provider_usage->>'extra_credits')::int "
                   f"from credit_reservations where user_id='{owner}' and request_id='{surcharge_id}';") == "3"
        assert sql(f"select amount from credit_transactions where user_id='{owner}' "
                   f"and request_id='{surcharge_id}';") == "-3"
        # Request IDs are scoped to the authenticated owner, even across replays.
        assert json.loads(sql(f"select jevexa_credit_reserve('{second}','{surcharge_id}',"
                              "'content_generation',1000);"))["duplicate"] is False
        assert json.loads(sql(f"select jevexa_credit_release('{second}','{surcharge_id}');"))["ok"]
        assert sql(f"select balance from user_credits where user_id='{second}';") == "100"
        assert sql(f"select balance from user_credits where user_id='{owner}';") == "97"
        print("PASS surcharge replay, owner-scoped request IDs and independent balances")

        contested = str(uuid4())
        assert json.loads(sql(reserve(contested)))["ok"]
        outcomes = race(wallet, [
            f"select jevexa_credit_settle('{owner}','{contested}',1000)",
            f"select jevexa_credit_release('{owner}','{contested}')"
        ])
        status = sql(f"select status from credit_reservations where request_id='{contested}';")
        assert status in ("settled", "released")
        winner = 0 if status == "settled" else 1
        assert outcomes[winner][0] == 0 and json.loads(outcomes[winner][1])["ok"]
        loser = outcomes[1 - winner]
        reason = "Settled usage cannot be released" if winner == 0 else "reservation is no longer active"
        assert loser[0] != 0 and reason in loser[2], outcomes
        expected = "96" if winner == 0 else "97"
        assert sql(f"select balance from user_credits where user_id='{owner}';") == expected
        assert sql(f"select sum(amount) from credit_transactions where user_id='{owner}';") == expected
        assert sql("select count(*) from credit_reservations where status='reserved';") == "0"
        print("PASS racing settlement and release have one final outcome, matching ledger and no holds")

        # A 1.25 OCR workload factor turns 1,600 provider tokens into 2,000 billed units.
        sql("insert into jevexa_service_pricing(service_key,display_name,integration_status,credits_per_1000_tokens,enabled)"
            " values ('document_ocr','OCR','available',1,true);")
        for estimated, debit in ((2000, 2), (1000, 1)):
            rid = str(uuid4())
            hold = json.loads(sql(f"select jevexa_credit_reserve('{second}','{rid}','document_ocr',{estimated});"))
            assert hold["reserved_credits"] == debit
            result = json.loads(sql(f"select jevexa_credit_settle('{second}','{rid}',2000);"))
            assert result["charged_credits"] == debit
            assert sql("select metadata->>'total_tokens' from credit_transactions "
                       f"where user_id='{second}' and request_id='{rid}';") == "2000"
        assert sql(f"select balance from user_credits where user_id='{second}';") == "97"
        assert sql(f"select sum(amount) from credit_transactions where user_id='{second}';") == "97"
        print("PASS full OCR usage recorded at both reservation sizes, charges capped by ledger")

        # Only the current pricing seed, never the cleanup or other setup statements.
        source = (SQL / "complete_credit_and_saas_schema.sql").read_text(encoding="utf-8")
        start = source.index("insert into public.jevexa_service_pricing\n")
        sql(source[start:source.index(";", start) + 1])
        metered = ["content_generation", "mini_crm", "email_outreach", "document_ocr",
                   "social_assistant", "business_analytics", "workflow_automation", "data_management"]
        for charges in (dict.fromkeys(metered, 2), {"ai_chat": 1, "ai_chat_pro": 3, "ai_chat_max": 18, "ai_chat_ultra": 18}):
            uid = str(uuid4())
            sql(f"insert into auth.users values ('{uid}','{uid}@example.test','{{}}');")
            balance = 100
            for service, amount in charges.items():
                rid = str(uuid4())
                result = json.loads(sql(f"set role service_role; select jevexa_credit_reserve('{uid}','{rid}','{service}',2000);"))
                assert result["reserved_credits"] == amount, service
                settle_sql = f"set role service_role; select jevexa_credit_settle('{uid}','{rid}',1500);"
                balance -= amount
                for duplicate in (False, True):
                    result = json.loads(sql(settle_sql))
                    assert result["duplicate"] is duplicate and result["total_charged_credits"] == amount, service
                    assert result["balance"] == balance
                assert sql(f"select count(*)||','||sum(amount) from credit_transactions where user_id='{uid}' "
                           f"and request_id='{rid}' and service='{service}';") == f"1,{-amount}"
            assert sql(f"select sum(amount) from credit_transactions where user_id='{uid}';") == str(balance)
            assert sql(f"select count(*) from credit_reservations where user_id='{uid}' and status!='settled';") == "0"
        print("PASS eight metered workspaces and four chat tiers, single debits on replay, ledger totals and no holds")
    finally:
        subprocess.run([*control, "-m", "fast", "stop"], env=env, stdout=subprocess.DEVNULL, check=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pg-bin", type=Path, required=True, help="Directory containing initdb, pg_ctl and psql")
    parser.add_argument("--inspection-csv", type=Path, help="Compare the 33 catalog results with an offline fixture")
    arguments = parser.parse_args()
    if not __debug__:
        raise SystemExit("Run with assertions enabled.")
    with tempfile.TemporaryDirectory(prefix="jevexa-concurrency-") as temporary:
        verify(arguments.pg_bin.resolve(), Path(temporary), arguments.inspection_csv)

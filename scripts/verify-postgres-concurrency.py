"""Run independent PostgreSQL sessions against a new, private local cluster."""

import argparse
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
    start = signup.index("create or replace function public.handle_new_jevexa_user()")
    parts.append(signup[start:signup.index("-- Backfill", start)])
    return "\n".join(parts)


def verify(bin_dir, root):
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
        sql((SQL / "chat_sessions_migration.sql").read_text(encoding="utf-8"))
        sql("grant select,insert,update on chat_sessions to authenticated;")
        for schema in ("crm_and_outreach.sql", "team_management.sql", "workspace_integrity.sql"):
            sql((SQL / "migrations" / schema).read_text(encoding="utf-8"))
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
    finally:
        subprocess.run([*control, "-m", "fast", "stop"], env=env, stdout=subprocess.DEVNULL, check=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pg-bin", type=Path, required=True, help="Directory containing initdb, pg_ctl and psql")
    arguments = parser.parse_args()
    if not __debug__:
        raise SystemExit("Run with assertions enabled.")
    with tempfile.TemporaryDirectory(prefix="jevexa-concurrency-") as temporary:
        verify(arguments.pg_bin.resolve(), Path(temporary))

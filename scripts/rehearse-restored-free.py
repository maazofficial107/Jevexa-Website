"""Windows only. Verify the reviewed snapshot in a fresh, private, loopback-only PG17.

No remote connection options, migrations on hosted systems or row output.
The backup, test databases and credentials must stay outside the workspace.
"""
import hashlib
import os
from pathlib import Path
import re
import secrets
import socket
import subprocess
import tempfile

SCRIPTS = Path(__file__).resolve().parent
FIXTURES = SCRIPTS.parent / "tests" / "fixtures" / "production-free"
PRIVATE = Path(os.environ["LOCALAPPDATA"]) / "Jevexa" / "StagingBackup"
BACKUP = PRIVATE / "production-20261213-152705Z"
BIN = Path(os.environ["JEVEXA_PG_BIN"]).resolve()


def check(ok, label):
    if not ok:
        raise RuntimeError(label)


def load(name):
    return (SCRIPTS / name).read_text(encoding="utf8")


def run():
    check(os.name == "nt" and BACKUP.resolve().parent == PRIVATE.resolve(), "Unexpected platform or directory")
    # Pin the local restore inputs as well as the hosted archive before executing SQL.
    for name, digest in {
        "SHA256SUMS.txt": "118a1c14b70078414552269e22978e9506d171b2f757e55c34c3f526404ac4e7",
        "local-roles.sql": "acd1e8af655eab14a03d922a3501a30362b1d9ca25b2a583c4d88cf1cd57cc39",
        "local.list": "8fb4064fc3f749427bd167b2685ef758dc0e153e08eaa6ae7441415384715871",
    }.items():
        check(hashlib.sha256((BACKUP / name).read_bytes()).hexdigest() == digest, "Unreviewed restore input")
    for line in (BACKUP / "SHA256SUMS.txt").read_text().splitlines():
        digest, name = line.split("  ", 1)
        check(Path(name).name == name, "Unexpected manifest path")
        check(hashlib.sha256((BACKUP / name).read_bytes()).hexdigest() == digest, "Snapshot integrity")
    archive = BACKUP / "database.dump"
    check(hashlib.sha256(archive.read_bytes()).hexdigest() ==
          "154613d6b2277880d8e0f6e80e91a5bb9d935708fd744159486e6f817bcc0157", "Unreviewed archive")
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = str(sock.getsockname()[1])
    env = {k: os.environ[k] for k in ("SystemRoot", "TEMP", "TMP", "PATH") if k in os.environ}
    env.update(PGHOST="127.0.0.1", PGPORT=port, PGUSER="supabase_admin", PGDATABASE="postgres",
               PGPASSWORD=secrets.token_urlsafe(40), PGCLIENTENCODING="UTF8", PGSSLMODE="disable")

    def tool(name, *args, sql=None):
        # A long-lived Windows server must not inherit the launcher's capture pipes.
        if name == "pg_ctl":
            proc = subprocess.run([str(BIN / "pg_ctl.exe"), *args], env=env,
                                  stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                  stderr=subprocess.DEVNULL, timeout=100)
            check(proc.returncode == 0, "Local PostgreSQL server control failed")
            return ""
        proc = subprocess.run([str(BIN / (name + ".exe")), *args], env=env, capture_output=True,
                              input=sql.encode() if sql else None, timeout=150)
        if proc.returncode:
            # Do not log database contents, error details or SQL literals.
            code = re.search(rb"ERROR:\s+([A-Z0-9]{5}):", proc.stderr)
            raise RuntimeError(name + " failed " + (code[1].decode() if code else ""))
        return proc.stdout.decode("utf8").strip()

    def sql(text):
        return tool("psql", "-wXqAt", "-v", "ON_ERROR_STOP=1", "-v", "VERBOSITY=verbose", sql=text)

    check(" 17." in tool("pg_restore", "--version"), "Use PostgreSQL 17")
    with tempfile.TemporaryDirectory(dir=PRIVATE, prefix="restore-check-") as tmp:
        data = Path(tmp) / "pgdata"
        with tempfile.NamedTemporaryFile(dir=tmp, delete_on_close=False) as pw:
            pw.write((env["PGPASSWORD"] + "\n").encode())
            pw.close()
            tool("initdb", "-D", str(data), "-U", env["PGUSER"], "--locale=C", "--encoding=UTF8",
                 "--auth=scram-sha-256", "--pwfile=" + pw.name)
        tool("pg_ctl", "-D", str(data), "-l", str(Path(tmp) / "local.log"), "-w", "-o",
             "-h 127.0.0.1 -p " + port + " -c wal_level=logical -c max_logical_replication_workers=0 "
             "-c log_min_error_statement=panic -c shared_preload_libraries=pg_stat_statements", "start")
        try:
            def verify_local():
                check(Path(sql("show data_directory;")).resolve() == data.resolve(), "Local path mismatch")
                check(sql("select inet_server_addr()='127.0.0.1' and current_user='supabase_admin';") == "t",
                      "Local guard failed")

            verify_local()
            tool("psql", "-wXqAt", "-v", "ON_ERROR_STOP=1", "-f", str(BACKUP / "local-roles.sql"))
            tool("pg_restore", "-w", "--exit-on-error", "-d", "postgres",
                 "-L", str(BACKUP / "local.list"), str(archive))
            verify_local()
            catalog = "with expected_tables" + load("verify-staging-schema.sql").split("with expected_tables", 1)[1].split("commit;")[0]
            before = sql(catalog)
            check(len(before.splitlines()) == 33 and before.count("|ok") == 18, "Unexpected baseline")
            print("Restored baseline 18/33", flush=True)
            migration = load("rehearse-production-free.sql").rstrip()
            check(migration.endswith("rollback;") and not re.search(r"(?im)^\s*commit\b", migration), "Unsafe rehearsal")
            supplement = "with expected(" + load("verify-nonpayment-readiness.sql").split("with expected(", 1)[1].split("rollback;")[0]
            contract = "with candidates" + load("verify-production-settlement.sql").split("with candidates", 1)[1].split("rollback;")[0]
            tests = (FIXTURES / "restored-checks.sql").read_text(encoding="utf8")
            results = sql(migration[:-9] + "\n" + catalog + "\n" + supplement + "\n" + contract +
                          "\nset local jevexa.local_rehearsal='on';\n" + tests + "\nrollback;").splitlines()
            check(sql(catalog) == before, "Rollback verification failed")
            check(len(results) == 50 and all(x.endswith("|ok") for x in results[:33]), "Catalog failed")
            common = [x for x in results[33:49] if not x.startswith("settlement/")]
            check(len(common) == 14 and all(x.endswith("|ok") for x in common), "Rates, holds or trigger")
            check(results[-1] == "t", "Production settlement contract")
            print("PASS 33/33 catalog, 14/14 shared checks, defaulted RPC contract, functional checks and rollback")
        finally:
            tool("pg_ctl", "-D", str(data), "-m", "fast", "-w", "stop")


if __name__ == "__main__":
    run()

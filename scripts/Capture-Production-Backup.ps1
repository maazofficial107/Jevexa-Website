# Captures and restore-verifies a fresh logical backup of production Supabase (byopcuspgnhwsrmsxqvm).
# Requires interactive `supabase login` via Production-Backup-Login.cmd and -ConfirmFreshBackup.
param(
    [switch]$CheckOnly,
    [switch]$ConfirmFreshBackup,
    [switch]$LogoutAfter,
    [string]$PgBin = $env:JEVEXA_PG_BIN
)
$ErrorActionPreference = 'Stop'
$projectRef = 'byopcuspgnhwsrmsxqvm'
$stagingBackupDir = Join-Path $env:LOCALAPPDATA 'Jevexa\StagingBackup'
$supabaseCmd = Join-Path $stagingBackupDir 'node_modules\.bin\supabase.cmd'
$caCert = Join-Path $stagingBackupDir 'prod-ca-2021.crt'
$repoRoot = Split-Path -Parent $PSScriptRoot
$pkgDir = Join-Path $repoRoot 'scripts\production-free-migration'

if (-not $PgBin) {
    $detected = Get-ChildItem -Path (Join-Path $env:LOCALAPPDATA 'Temp') -Filter 'pg_ctl.exe' -Recurse -ErrorAction SilentlyContinue |
        Where-Object { $_.FullName -match 'jevexa-pg17' } | Select-Object -First 1
    if ($detected) { $PgBin = $detected.DirectoryName }
}
if (-not $PgBin -or -not (Test-Path -LiteralPath (Join-Path $PgBin 'pg_dump.exe'))) {
    throw 'PostgreSQL 17 bin directory not found. Supply -PgBin or set JEVEXA_PG_BIN.'
}
foreach ($tool in @('pg_dump.exe', 'pg_dumpall.exe', 'pg_restore.exe', 'psql.exe', 'initdb.exe', 'pg_ctl.exe')) {
    if (-not (Test-Path -LiteralPath (Join-Path $PgBin $tool))) { throw "Missing PG17 binary: $tool" }
}
if (-not (Test-Path -LiteralPath $supabaseCmd)) { throw "Missing Supabase CLI at $supabaseCmd" }
if (-not (Test-Path -LiteralPath $caCert)) { throw "Missing TLS CA certificate at $caCert" }

if ($CheckOnly) {
    $ver = (& (Join-Path $PgBin 'pg_dump.exe') --version) | Out-String
    if ($ver -notmatch '17\.') { throw "Expected PostgreSQL 17 pg_dump, got: $ver" }
    Write-Output ("BACKUP_PREP_OK project=" + $projectRef + " pg17=" + $ver.Trim() + " ca_cert=true supabase_cli=true")
    exit 0
}

if (-not $ConfirmFreshBackup) {
    throw 'Refusing fresh remote backup without -ConfirmFreshBackup.'
}

# Verify active Supabase CLI session (never prints tokens)
$env:SUPABASE_TELEMETRY_DISABLED = '1'
$prevEap = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
$projectsOut = & $supabaseCmd projects list --output json 2>$null
$projectsExit = $LASTEXITCODE
$ErrorActionPreference = $prevEap
if ($projectsExit -ne 0 -or -not $projectsOut) {
    throw 'Supabase CLI is not signed in. Double-click %LOCALAPPDATA%\Jevexa\StagingBackup\Production-Backup-Login.cmd first.'
}
$projects = $projectsOut | ConvertFrom-Json
$targetProject = $projects | Where-Object { $_.id -eq $projectRef -or $_.ref -eq $projectRef } | Select-Object -First 1
if (-not $targetProject) {
    throw "Confirmed project $projectRef not found in active Supabase CLI account."
}
$projectRegion = if ($targetProject.PSObject.Properties['region'] -and $targetProject.region) { $targetProject.region } else { 'ap-northeast-2' }

$stamp = (Get-Date).ToUniversalTime().ToString('yyyyMMdd-HHmmssZ')
$outDir = Join-Path $stagingBackupDir ("production-" + $stamp)
New-Item -ItemType Directory -Path $outDir -Force | Out-Null

# Lock output directory ACLs to CurrentUser + SYSTEM + Administrators
$acl = Get-Acl -LiteralPath $outDir
$acl.SetAccessRuleProtection($true, $false)
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
foreach ($id in @($sid, [Security.Principal.SecurityIdentifier]'S-1-5-18', [Security.Principal.SecurityIdentifier]'S-1-5-32-544')) {
    $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($id, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')))
}
Set-Acl -LiteralPath $outDir -AclObject $acl

# Resolve session pooler host cleanly without PS7 operators
$prevEap = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
$poolerOut = & $supabaseCmd --experimental postgres-config get --project-ref $projectRef --output json 2>$null
$poolerExit = $LASTEXITCODE
$ErrorActionPreference = $prevEap
$poolerCfg = if ($poolerExit -eq 0 -and $poolerOut) { $poolerOut | ConvertFrom-Json } else { $null }
$pgHost = if ($poolerCfg -and $poolerCfg.PSObject.Properties['pooler_host'] -and $poolerCfg.pooler_host) {
    $poolerCfg.pooler_host
} else {
    "aws-0-$projectRegion.pooler.supabase.com"
}

$secDbPass = Read-Host -Prompt "Enter temporary/database password for postgres.$projectRef (hidden)" -AsSecureString
if ($secDbPass.Length -eq 0) { throw 'Cancelled: database password required.' }
$plainPass = $null
try {
    $plainPass = [Net.NetworkCredential]::new('', $secDbPass).Password
    $env:PGPASSWORD = $plainPass
    $env:PGSSLMODE = 'verify-full'
    $env:PGSSLROOTCERT = $caCert

    $dumpFile = Join-Path $outDir 'database.dump'
    $rolesFile = Join-Path $outDir 'roles.sql'

    Write-Host "Dumping roles from $projectRef..."
    & (Join-Path $PgBin 'pg_dumpall.exe') -h $pgHost -p 5432 -U ("postgres." + $projectRef) --roles-only --no-role-passwords -f $rolesFile
    if ($LASTEXITCODE -ne 0) { throw 'pg_dumpall failed.' }

    Write-Host "Dumping custom database archive from $projectRef..."
    & (Join-Path $PgBin 'pg_dump.exe') -h $pgHost -p 5432 -U ("postgres." + $projectRef) -d postgres --format=custom -f $dumpFile
    if ($LASTEXITCODE -ne 0) { throw 'pg_dump failed.' }
} finally {
    $plainPass = $null
    $env:PGPASSWORD = $null
    $secDbPass.Dispose()
}

# Build local-roles.sql and local.list (skipping unavailable supabase_vault extension locally)
$rolesFiltered = (Get-Content -LiteralPath (Join-Path $outDir 'roles.sql')) -replace '^CREATE ROLE supabase_admin;$', '-- local bootstrap already exists'
$rolesLocal = Join-Path $outDir 'local-roles.sql'
[IO.File]::WriteAllLines($rolesLocal, $rolesFiltered)

$tocLines = & (Join-Path $PgBin 'pg_restore.exe') -l (Join-Path $outDir 'database.dump')
if ($LASTEXITCODE -ne 0) { throw 'pg_restore -l failed while building local.list.' }
$localListLines = $tocLines | Where-Object {
    $_ -and -not $_.StartsWith(';') `
        -and $_ -notmatch 'EXTENSION(?:\s+-)?\s+supabase_vault\b' `
        -and $_ -notmatch '^\d+;\s+\d+\s+\d+\s+(?:ACL|FUNCTION|TABLE DATA|TABLE)\s+vault\s'
}
$localListPath = Join-Path $outDir 'local.list'
[IO.File]::WriteAllLines($localListPath, $localListLines)

# Build SHA256SUMS.txt
$sums = foreach ($name in @('database.dump', 'roles.sql', 'local-roles.sql', 'local.list')) {
    $h = (Get-FileHash -LiteralPath (Join-Path $outDir $name) -Algorithm SHA256).Hash.ToLowerInvariant()
    "$h  $name"
}
[IO.File]::WriteAllLines((Join-Path $outDir 'SHA256SUMS.txt'), $sums)

# Restore-verify in isolated temporary PG17 cluster using 01_preflight_readonly.sql & rehearse-production-free.sql
Write-Host "Verifying backup integrity in isolated local PG17 cluster..."
$tempCluster = Join-Path $stagingBackupDir ("verify-fresh-" + [guid]::NewGuid().ToString('N').Substring(0, 10))
New-Item -ItemType Directory -Path $tempCluster -Force | Out-Null
$pgData = Join-Path $tempCluster 'pgdata'
$pwFile = Join-Path $tempCluster 'pw.txt'
$localPass = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
[IO.File]::WriteAllText($pwFile, $localPass + "`n")
$sock = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
$sock.Start()
$port = ([Net.IPEndPoint]$sock.LocalEndpoint).Port
$sock.Stop()

try {
    $env:PGHOST = '127.0.0.1'
    $env:PGPORT = "$port"
    $env:PGUSER = 'supabase_admin'
    $env:PGDATABASE = 'postgres'
    $env:PGPASSWORD = $localPass
    $env:PGSSLMODE = 'disable'

    & (Join-Path $PgBin 'initdb.exe') -D $pgData -U supabase_admin --locale=C --encoding=UTF8 --auth=scram-sha-256 --pwfile=$pwFile | Out-Null
    Remove-Item -LiteralPath $pwFile -Force
    $pgCtl = Join-Path $PgBin 'pg_ctl.exe'
    $pgLog = Join-Path $tempCluster 'pg.log'
    $pgOpts = "-h 127.0.0.1 -p $port -c wal_level=logical -c max_logical_replication_workers=0 -c shared_preload_libraries=pg_stat_statements"
    # Detach stdio cleanly on Windows so child postgres.exe does not hold PowerShell pipes open
    & python -c "import subprocess, sys; sys.exit(subprocess.run([sys.argv[1], '-D', sys.argv[2], '-l', sys.argv[3], '-w', '-o', sys.argv[4], 'start'], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=45).returncode)" $pgCtl $pgData $pgLog $pgOpts
    if ($LASTEXITCODE -ne 0) { throw 'Local PG17 cluster failed to start.' }
    try {
        & (Join-Path $PgBin 'psql.exe') -wXqAt -v ON_ERROR_STOP=1 -f $rolesLocal | Out-Null
        if ($LASTEXITCODE -ne 0) { throw 'Local roles restore check failed.' }
        & (Join-Path $PgBin 'pg_restore.exe') -w --exit-on-error -d postgres -L $localListPath (Join-Path $outDir 'database.dump')
        if ($LASTEXITCODE -ne 0) { throw 'Fresh backup restore check failed.' }
        & (Join-Path $PgBin 'psql.exe') -wXqAt -v ON_ERROR_STOP=1 -f (Join-Path $pkgDir '01_preflight_readonly.sql') | Out-Null
        if ($LASTEXITCODE -ne 0) { throw 'Fresh backup preflight check failed.' }
        & (Join-Path $PgBin 'psql.exe') -wXqAt -v ON_ERROR_STOP=1 -f (Join-Path $repoRoot 'scripts\rehearse-production-free.sql') | Out-Null
        if ($LASTEXITCODE -ne 0) { throw 'Fresh backup rehearsal check failed.' }
    } finally {
        & python -c "import subprocess, sys; subprocess.run([sys.argv[1], '-D', sys.argv[2], '-m', 'fast', '-w', 'stop'], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30)" $pgCtl $pgData
    }
} finally {
    $env:PGPASSWORD = $null
    if (Test-Path -LiteralPath $tempCluster) { Remove-Item -LiteralPath $tempCluster -Recurse -Force -ErrorAction SilentlyContinue }
    if ($LogoutAfter) {
        $prevEap = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        & $supabaseCmd logout --yes 2>$null | Out-Null
        $ErrorActionPreference = $prevEap
    }
}

[IO.File]::WriteAllText((Join-Path $stagingBackupDir 'prod-backup-current.txt'), "production-$stamp")
Write-Output ("FRESH_BACKUP_VERIFIED dir=production-" + $stamp + " host=" + $pgHost + " restore=ok preflight=ok rehearsal=ok")

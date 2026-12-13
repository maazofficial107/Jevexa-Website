# Owner-operated only. Verifies SHA256SUMS.txt, copies the selected migration SQL to clipboard,
# and opens the production Supabase SQL Editor (byopcuspgnhwsrmsxqvm).
param(
    [ValidateSet('01', '02', '03', '04')]
    [string]$Step = '01',
    [switch]$CheckOnly
)
$ErrorActionPreference = 'Stop'
$dir = $PSScriptRoot
$manifest = Join-Path $dir 'SHA256SUMS.txt'
if (!(Test-Path -LiteralPath $manifest)) { throw 'Missing SHA256SUMS.txt' }

foreach ($line in Get-Content -LiteralPath $manifest) {
    if ([string]::IsNullOrWhiteSpace($line)) { continue }
    $parts = $line -split '  ', 2
    if ($parts.Count -ne 2) { throw "Malformed SHA256SUMS line: $line" }
    $target = Join-Path $dir $parts[1]
    if (!(Test-Path -LiteralPath $target)) { throw "Missing manifest file: $($parts[1])" }
    $actual = (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actual -ne $parts[0].ToLowerInvariant()) {
        throw "Checksum mismatch for $($parts[1]). Stop and review."
    }
}

$files = @{
    '01' = '01_preflight_readonly.sql'
    '02' = '02_apply_production_free_repair.sql'
    '03' = '03_post_migration_verify.sql'
    '04' = '04_rollback_production_free.sql'
}
$selected = $files[$Step]
$sql = [IO.File]::ReadAllText((Join-Path $dir $selected))
if ([string]::IsNullOrWhiteSpace($sql)) { throw "Empty SQL file: $selected" }

if ($CheckOnly) {
    Write-Output "SHA256SUMS verified (5/5). Selected step $Step -> $selected ($($sql.Length) chars)."
    exit 0
}

Write-Host "JEVEXA Production SQL Helper | Project: byopcuspgnhwsrmsxqvm | Step: $Step ($selected)"
if ($Step -eq '02') {
    Write-Host 'CONFIRM before continuing:'
    Write-Host '  1. Fresh production backup completed and verified.'
    Write-Host '  2. Step 01 preflight passed (12/12 rates ok, 0 open holds, 0 ownership conflicts).'
    Write-Host '  3. Write pause active and rollback operator named.'
} elseif ($Step -eq '04') {
    Write-Host 'WARNING: Emergency rollback script. Will refuse automatically if live customer data exists in new objects.'
}
Write-Host 'Press Enter to verify checksum, copy SQL to clipboard, and open Production SQL Editor (or Ctrl+C to cancel).'
[void](Read-Host)
Set-Clipboard -Value $sql
Write-Host "Copied $selected to clipboard. Confirm project is byopcuspgnhwsrmsxqvm (jevexa-ai), paste into a NEW SQL tab, and Run."
Start-Process -FilePath 'https://supabase.com/dashboard/project/byopcuspgnhwsrmsxqvm/sql/new'

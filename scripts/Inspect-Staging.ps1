# Owner-operated only. No credentials, database connection or SQL submission.
param([switch]$CheckOnly)
$ErrorActionPreference = 'Stop'
$sql = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'verify-staging-schema.sql')).Replace("`r", '')
$sha = [Security.Cryptography.SHA256]::Create()
try {
    $hash = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($sql))).Replace('-', '')
} finally { $sha.Dispose() }
if ($hash -ne 'ac90576f8bfe70b21961095b0b69f77a4c407752b2c1c52d7f887318b52c4941') {
    throw 'The reviewed SQL has changed. Stop and request a fresh review.'
}
$query = $sql.Replace('select kind, object_name, result from checks order by kind, object_name;', @'
select 'JEVEXA check | ' || count(*) || ' checks | ' ||
  coalesce(string_agg(kind || ' ' || object_name || ' = ' || result, ' | ' order by kind, object_name)
    filter (where result <> 'ok'), 'all ok') as report from checks;
'@)
if (!$query.Contains('as report from checks;')) { throw 'Cannot prepare the summary.' }
if ($CheckOnly) { Write-Output $query; exit 0 }
Write-Host 'No password or API key is needed in this window.'
Write-Host 'This will replace the clipboard with a read-only check and open Supabase.'
Write-Host 'Press Enter to continue or close this window to cancel.'
[void](Read-Host)
Set-Clipboard -Value $query
Write-Host 'Confirm the project is jevexa-staging. Stop if any other project is shown.'
Write-Host 'In a NEW empty SQL editor, press Ctrl+V and click Run once.'
Write-Host 'Return only the single result starting with JEVEXA check. Do not share any other screen or keys.'
Start-Process -FilePath 'https://supabase.com/dashboard/project/qibnzlmgewlwzdrihcrs/sql/new'

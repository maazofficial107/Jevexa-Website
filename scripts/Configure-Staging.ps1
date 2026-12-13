# Local Windows entry only. Never pass a credential on the command line.
param([switch]$CheckOnly)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$origin = 'https://qibnzlmgewlwzdrihcrs.supabase.co'
$root = Split-Path -Parent $PSScriptRoot
$path = Join-Path $root '.dev.vars'

function Test-PrivateStagingFile {
    $file = Get-Item -LiteralPath $path -Force
    if ($file.LinkType -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint)) { return $false }
    git -C $root check-ignore -q -- .dev.vars
    if ($LASTEXITCODE -ne 0) { return $false }
    $acl = Get-Acl -LiteralPath $path
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
    if (!$acl.AreAccessRulesProtected -or $acl.GetOwner([Security.Principal.SecurityIdentifier]) -ne $sid) { return $false }
    foreach ($rule in $acl.Access) {
        if ($rule.AccessControlType -eq 'Allow' -and
            $rule.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value -notin @($sid.Value, 'S-1-5-18', 'S-1-5-32-544')) { return $false }
    }
    $lines = [IO.File]::ReadAllLines($path)
    foreach ($name in 'SUPABASE_URL','SUPABASE_ANON_KEY','JEVEXA_ENVIRONMENT') {
        if (@($lines -match "^\s*(export\s+)?$name\s*=").Count -ne 1) { return $false }
    }
    return [bool](($lines -ccontains "SUPABASE_URL=$origin") -and
        ($lines -ccontains 'JEVEXA_ENVIRONMENT=staging') -and
        !($lines -match '^\s*(export\s+)?SUPABASE_SERVICE_ROLE_KEY\s*='))
}

function Test-PrivateStagingKey([string]$key) {
    $legacy = $key -cmatch '^eyJ[\w-]+\.[\w-]+\.[\w-]+$'
    if ($legacy) {
        $payload = $key.Split('.')[1].Replace('-', '+').Replace('_', '/')
        $payload += '=' * ((4 - $payload.Length % 4) % 4)
        $claims = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($payload)) | ConvertFrom-Json
        if ($claims.role -cne 'service_role' -or $claims.ref -cne ([Uri]$origin).Host.Split('.')[0]) { return $false }
    } elseif ($key -cnotmatch '^sb_secret_[A-Za-z0-9_-]{20,}$') { return $false }
    Add-Type -AssemblyName System.Net.Http
    $handler = [Net.Http.HttpClientHandler]::new()
    $handler.AllowAutoRedirect = $false
    $client = [Net.Http.HttpClient]::new($handler)
    try {
        $client.Timeout = [TimeSpan]::FromSeconds(15)
        $client.DefaultRequestHeaders.Add('apikey', $key)
        if ($legacy) { $client.DefaultRequestHeaders.Add('Authorization', "Bearer $key") }
        $reply = $client.GetAsync("$origin/rest/v1/jevexa_service_pricing?select=service_key&limit=0").GetAwaiter().GetResult()
        return $reply.IsSuccessStatusCode -and $reply.Content.ReadAsStringAsync().GetAwaiter().GetResult().Trim() -eq '[]'
    } finally { $client.Dispose() }
}

try {
    if (!(Test-PrivateStagingFile)) {
        Write-Host 'Stopped. Check file privacy, existing key or staging target. No settings changed.'
        exit 1
    }
    if ($CheckOnly) {
        Write-Host 'Ready for private staging setup. No key requested or network connection made.'
        exit 0
    }
    Write-Host 'JEVEXA   |   jevexa-staging only'
    Write-Host 'In Supabase open jevexa-staging > Settings > API Keys.'
    Write-Host 'Copy the existing staging secret key. Never use a production key or password.'
    Write-Host 'Paste here only. Press Enter to check and save locally, or leave blank to cancel.'
    $secure = Read-Host -Prompt 'Private staging key' -AsSecureString
    if ($secure.Length -eq 0) { Write-Host 'Cancelled.'; exit 0 }
    $key = [Net.NetworkCredential]::new('', $secure).Password.Trim()
    if (!(Test-PrivateStagingKey $key) -or !(Test-PrivateStagingFile)) {
        Write-Host 'Staging validation failed. No settings changed.'
        exit 1
    }
    [IO.File]::AppendAllText($path, [Environment]::NewLine + 'SUPABASE_SERVICE_ROLE_KEY=' + $key + [Environment]::NewLine)
    Write-Host 'Staging key verified and saved privately. You can close this window.'
} catch {
    Write-Host 'Setup could not finish. Report this message only. Do not share the key.'
    exit 1
} finally {
    $key = $null
    if ($secure) { $secure.Dispose() }
}

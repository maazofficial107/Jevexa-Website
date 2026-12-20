# Owner-approved production Worker staging/deployment helper.
# Never deploys unless -ConfirmApprovedDeploy is explicitly supplied.
# Loads TURNSTILE_SECRET_KEY from DPAPI vault (prod-turnstile.dpapi) and prompts securely
# for CONTACT_FROM_EMAIL / CONTACT_TO_EMAIL without echoing secrets or storing plaintext keys in git.
# Canonical production admin email (must be confirmed in Supabase Auth and set in Cloudflare Dashboard):
#   JEVEXA_ADMIN_EMAIL=maazofficial107@gmail.com
# Note: intentionally NOT set in wrangler.jsonc vars to avoid colliding with Cloudflare Dashboard Secret bindings.
param(
    [switch]$CheckOnly,
    [switch]$ConfirmApprovedDeploy,
    [string]$ContactFromEmail,
    [string]$ContactToEmail
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$vaultPath = Join-Path $env:LOCALAPPDATA 'Jevexa\StagingBackup\prod-turnstile.dpapi'
$wrangler = Join-Path $root 'node_modules\.bin\wrangler.cmd'
$cfgPath = Join-Path $root 'wrangler.jsonc'

if (!(Test-Path -LiteralPath $vaultPath)) {
    throw "Missing DPAPI Turnstile vault at $vaultPath"
}
$vault = Get-Content -LiteralPath $vaultPath -Raw | ConvertFrom-Json
if (-not $vault.sitekey -or -not $vault.secret_dpapi) {
    throw 'Invalid Turnstile DPAPI vault payload.'
}
# Validate DPAPI decryption for current Windows user without exposing plaintext
$secCheck = ConvertTo-SecureString -String $vault.secret_dpapi
$secCheck.Dispose()

if (!(Test-Path -LiteralPath (Join-Path $root 'dist\index.html'))) {
    throw 'Build output dist/ is missing. Run npm run build first.'
}
if (Test-Path -LiteralPath (Join-Path $root 'dist\.dev.vars')) {
    throw 'Unsafe secret file detected inside dist/.'
}

if ($CheckOnly) {
    Write-Output ("DEPLOY_PREP_OK sitekey=" + $vault.sitekey + " domains=" + ($vault.domains -join ',') + " dist_ready=true")
    exit 0
}

if (-not $ConfirmApprovedDeploy) {
    throw 'Refusing production Worker upload/deploy without -ConfirmApprovedDeploy.'
}

$fromEmail = if ($ContactFromEmail) { $ContactFromEmail.Trim() } else { ([string](Read-Host -Prompt 'Verified Resend sender (CONTACT_FROM_EMAIL, e.g. support@jevexaai.com)')).Trim() }
if ($fromEmail -notmatch '^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$') {
    throw 'Invalid CONTACT_FROM_EMAIL.'
}
$toEmail = if ($ContactToEmail) { $ContactToEmail.Trim() } else { ([string](Read-Host -Prompt 'Approved support/contact inbox (CONTACT_TO_EMAIL, e.g. support@jevexaai.com)')).Trim() }
if ($toEmail -notmatch '^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$') {
    throw 'Invalid CONTACT_TO_EMAIL.'
}

$secTurnstile = ConvertTo-SecureString -String $vault.secret_dpapi
$turnstileSecretPlain = $null
$tmpSecrets = Join-Path $env:LOCALAPPDATA ("Jevexa\StagingBackup\tmp-prod-secrets-" + [guid]::NewGuid().ToString('N') + '.json')
try {
    $turnstileSecretPlain = [Net.NetworkCredential]::new('', $secTurnstile).Password
    $secretsObj = [ordered]@{
        TURNSTILE_SITE_KEY = $vault.sitekey
        TURNSTILE_SECRET_KEY = $turnstileSecretPlain
        TURNSTILE_ENABLED = 'true'
        TURNSTILE_PRODUCTION_ENABLED = 'true'
        TURNSTILE_AUTH_ENABLED = 'false'
        CONTACT_FROM_EMAIL = $fromEmail
        CONTACT_TO_EMAIL = $toEmail
    }
    [IO.File]::WriteAllText($tmpSecrets, ($secretsObj | ConvertTo-Json -Compress), [Text.Encoding]::UTF8)

    Push-Location $root
    try {
        & npm.cmd run build:assets
        if ($LASTEXITCODE -ne 0) { throw 'Asset build failed.' }
        Write-Host 'Uploading staged version with production secrets (not yet serving traffic)...'
        & $wrangler versions upload --config $cfgPath --secrets-file $tmpSecrets
        if ($LASTEXITCODE -ne 0) { throw 'wrangler versions upload failed.' }
        Write-Host 'Staged version uploaded. Inspect the printed Version ID, then deploy with:'
        Write-Host '  .\node_modules\.bin\wrangler.cmd versions deploy <VERSION-ID>@100 --config wrangler.jsonc'
    } finally {
        Pop-Location
    }
} finally {
    $turnstileSecretPlain = $null
    if ($secTurnstile) { $secTurnstile.Dispose() }
    if (Test-Path -LiteralPath $tmpSecrets) {
        Remove-Item -LiteralPath $tmpSecrets -Force -ErrorAction SilentlyContinue
    }
}

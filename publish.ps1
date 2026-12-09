# Publish dsh-photo-organizer to npm.
#
# The only thing this needs from you is an npm **Automation** token
# (npmjs.com → Access Tokens → Generate → Automation). It is never written to
# disk by this script; it goes into a throwaway userconfig that is deleted on
# exit.
#
#   $env:NPM_TOKEN = 'npm_xxxxxxxxxxxxxxxxxxxx'
#   pwsh ./publish.ps1
#
# Add -DryRun to see exactly which files would ship and stop before uploading.

[CmdletBinding()]
param(
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $root

if (-not $env:NPM_TOKEN) {
  throw "NPM_TOKEN is empty. Set it to an Automation token first: `$env:NPM_TOKEN = 'npm_...'"
}

$tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("npmrc-" + [guid]::NewGuid().ToString('N'))
@"
registry=https://registry.npmjs.org/
//registry.npmjs.org/:_authToken=$env:NPM_TOKEN
access=public
"@ | Set-Content -Path $tmp -Encoding ascii -NoNewline

try {
  Write-Host "== pack contents ==" -ForegroundColor Cyan
  npm pack --dry-run --userconfig $tmp
  if ($DryRun) {
    Write-Host "`nDry run: nothing was uploaded." -ForegroundColor Yellow
    return
  }

  Write-Host "`n== publish ==" -ForegroundColor Cyan
  npm publish --access public --userconfig $tmp
  if ($LASTEXITCODE -ne 0) { throw "npm publish failed with exit code $LASTEXITCODE" }

  Write-Host "`n== verify ==" -ForegroundColor Cyan
  npm view dsh-photo-organizer version dist.tarball --userconfig $tmp
  Write-Host "`nPublished. The marketplace feed (dshmarket.com/index.json) picks it up on the nightly probe (02:23 UTC)." -ForegroundColor Green
}
finally {
  Remove-Item $tmp -Force -ErrorAction SilentlyContinue
}

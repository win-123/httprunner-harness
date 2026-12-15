param(
  [Parameter(Mandatory = $true)]
  [string]$HelperPath
)

$ErrorActionPreference = "Stop"
$helper = (Resolve-Path -LiteralPath $HelperPath).Path

$probeText = & $helper --self-test
if ($LASTEXITCODE -ne 0) {
  throw "Native process-time self-test failed with exit code $LASTEXITCODE"
}
$probe = $probeText | ConvertFrom-Json

function Assert-QueryStatus {
  param(
    [System.Collections.IDictionary]$Request,
    [string]$ExpectedStatus,
    [int]$ExpectedExitCode = 0
  )
  $json = $Request | ConvertTo-Json -Compress
  $output = $json | & $helper
  $exitCode = $LASTEXITCODE
  if ($exitCode -ne $ExpectedExitCode) {
    throw "Expected helper exit code $ExpectedExitCode, got $exitCode"
  }
  $response = $output | ConvertFrom-Json
  if ($response.protocolVersion -ne 1 -or $response.status -ne $ExpectedStatus) {
    throw "Expected status $ExpectedStatus, got $($response | ConvertTo-Json -Compress)"
  }
}

$base = [ordered]@{
  protocolVersion = 1
  operation = "query-process-identity"
  platform = "win32"
  pid = [int]$probe.pid
  expectedStartIdentity = [string]$probe.expectedStartIdentity
}

Assert-QueryStatus -Request $base -ExpectedStatus "ALIVE_MATCH"

$mismatch = $base.Clone()
$mismatch.expectedStartIdentity = "win-filetime:1"
Assert-QueryStatus -Request $mismatch -ExpectedStatus "DEAD"

$malformedOutput = "{not-json" | & $helper
$malformedExit = $LASTEXITCODE
$malformedResponse = $malformedOutput | ConvertFrom-Json
if ($malformedExit -ne 2 -or $malformedResponse.protocolVersion -ne 1 -or
    $malformedResponse.status -ne "UNKNOWN") {
  throw "Malformed request did not fail closed with UNKNOWN."
}

Write-Host "Windows process identity protocol smoke tests passed."

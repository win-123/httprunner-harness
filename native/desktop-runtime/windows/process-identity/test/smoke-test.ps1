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
  $startInfo = [System.Diagnostics.ProcessStartInfo]::new()
  $startInfo.FileName = $helper
  $startInfo.UseShellExecute = $false
  $startInfo.CreateNoWindow = $true
  $startInfo.RedirectStandardInput = $true
  $startInfo.RedirectStandardOutput = $true
  $process = [System.Diagnostics.Process]::Start($startInfo)
  $process.StandardInput.NewLine = "`r`n"
  $process.StandardInput.WriteLine($json)
  $process.StandardInput.Close()
  $output = $process.StandardOutput.ReadToEnd()
  $process.WaitForExit()
  $exitCode = $process.ExitCode
  $process.Dispose()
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

# A PID outside the system's valid process range must be reported as absent,
# not as an access-denied or generic query failure.
$missing = $base.Clone()
$missing.pid = [uint32]::MaxValue
Assert-QueryStatus -Request $missing -ExpectedStatus "DEAD"

$malformedOutput = "{not-json" | & $helper
$malformedExit = $LASTEXITCODE
$malformedResponse = $malformedOutput | ConvertFrom-Json
if ($malformedExit -ne 2 -or $malformedResponse.protocolVersion -ne 1 -or
    $malformedResponse.status -ne "UNKNOWN") {
  throw "Malformed request did not fail closed with UNKNOWN."
}

$unknownField = $base.Clone()
$unknownField.unexpected = "reject"
$unknownOutput = ($unknownField | ConvertTo-Json -Compress) | & $helper
$unknownExit = $LASTEXITCODE
$unknownResponse = $unknownOutput | ConvertFrom-Json
if ($unknownExit -ne 2 -or $unknownResponse.status -ne "UNKNOWN") {
  throw "Request with unknown fields did not fail closed."
}

$oversizedInput = ('x' * 4096) | & $helper
$oversizedExit = $LASTEXITCODE
$oversizedResponse = $oversizedInput | ConvertFrom-Json
if ($oversizedExit -ne 2 -or $oversizedResponse.protocolVersion -ne 1 -or
    $oversizedResponse.status -ne "UNKNOWN") {
  throw "Oversized request did not fail closed with UNKNOWN."
}

$trailingData = ($base | ConvertTo-Json -Compress) + "`r`n" + "{}"
$trailingOutput = $trailingData | & $helper
$trailingExit = $LASTEXITCODE
$trailingResponse = $trailingOutput | ConvertFrom-Json
if ($trailingExit -ne 2 -or $trailingResponse.protocolVersion -ne 1 -or
    $trailingResponse.status -ne "UNKNOWN") {
  throw "Trailing request data did not fail closed with UNKNOWN."
}

Write-Host "Windows process identity protocol smoke tests passed."

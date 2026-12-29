param(
  [Parameter(Mandatory = $true)]
  [string]$HelperPath
)

$ErrorActionPreference = "Stop"
$helper = (Resolve-Path -LiteralPath $HelperPath).Path

function Invoke-HelperRequest {
  param([string]$InputText)

  $startInfo = [System.Diagnostics.ProcessStartInfo]::new()
  $startInfo.FileName = $helper
  $startInfo.UseShellExecute = $false
  $startInfo.CreateNoWindow = $true
  $startInfo.RedirectStandardInput = $true
  $startInfo.RedirectStandardOutput = $true
  $process = [System.Diagnostics.Process]::Start($startInfo)
  try {
    $process.StandardInput.NewLine = "`r`n"
    $process.StandardInput.WriteLine($InputText)
    $process.StandardInput.Close()
    $output = $process.StandardOutput.ReadToEnd()
    $process.WaitForExit()
    return [pscustomobject]@{
      ExitCode = $process.ExitCode
      Output = $output
    }
  }
  finally {
    $process.Dispose()
  }
}

# Keep the probe process alive while querying its PID. A one-shot --self-test
# that exits before the query would correctly be classified as DEAD.
$probeInfo = [System.Diagnostics.ProcessStartInfo]::new()
$probeInfo.FileName = $helper
$probeInfo.ArgumentList.Add("--self-test")
$probeInfo.UseShellExecute = $false
$probeInfo.CreateNoWindow = $true
$probeInfo.RedirectStandardInput = $true
$probeInfo.RedirectStandardOutput = $true
$probeProcess = [System.Diagnostics.Process]::Start($probeInfo)
try {
  $probeLine = $probeProcess.StandardOutput.ReadLine()
  if ([string]::IsNullOrWhiteSpace($probeLine)) {
    throw "Native process-time self-test did not return an identity."
  }
  $probe = $probeLine | ConvertFrom-Json

  $base = [ordered]@{
    protocolVersion = 1
    operation = "query-process-identity"
    platform = "win32"
    pid = [int]$probe.pid
    expectedStartIdentity = [string]$probe.expectedStartIdentity
  }

  function Copy-Request {
    param([System.Collections.IDictionary]$Request)
    $copy = [ordered]@{}
    foreach ($key in $Request.Keys) {
      $copy[$key] = $Request[$key]
    }
    return $copy
  }

  function Assert-QueryStatus {
    param(
      [System.Collections.IDictionary]$Request,
      [string]$ExpectedStatus,
      [int]$ExpectedExitCode = 0
    )
    $json = $Request | ConvertTo-Json -Compress
    $result = Invoke-HelperRequest -InputText $json
    if ($result.ExitCode -ne $ExpectedExitCode) {
      throw "Expected helper exit code $ExpectedExitCode, got $($result.ExitCode)"
    }
    $response = $result.Output | ConvertFrom-Json
    if ($response.protocolVersion -ne 1 -or $response.status -ne $ExpectedStatus) {
      throw "Expected status $ExpectedStatus, got $($response | ConvertTo-Json -Compress)"
    }
  }

  $captureRequest = [ordered]@{
    protocolVersion = 1
    operation = "capture-process-identity"
    platform = "win32"
    pid = [int]$probe.pid
  }
  $captureResult = Invoke-HelperRequest -InputText ($captureRequest | ConvertTo-Json -Compress)
  $captureResponse = $captureResult.Output | ConvertFrom-Json
  if ($captureResult.ExitCode -ne 0 -or $captureResponse.protocolVersion -ne 1 -or
      $captureResponse.status -ne "CAPTURED" -or
      $captureResponse.startIdentity -ne $probe.expectedStartIdentity) {
    throw "Capture operation did not return the probe's Windows start identity."
  }

  Assert-QueryStatus -Request $base -ExpectedStatus "ALIVE_MATCH"

  $mismatch = Copy-Request -Request $base
  $mismatch.expectedStartIdentity = "win-filetime:1"
  Assert-QueryStatus -Request $mismatch -ExpectedStatus "DEAD"

  $missing = Copy-Request -Request $base
  $missing.pid = [uint32]::MaxValue
  Assert-QueryStatus -Request $missing -ExpectedStatus "DEAD"

  $malformed = Invoke-HelperRequest -InputText "{not-json"
  $malformedResponse = $malformed.Output | ConvertFrom-Json
  if ($malformed.ExitCode -ne 2 -or $malformedResponse.protocolVersion -ne 1 -or
      $malformedResponse.status -ne "UNKNOWN") {
    throw "Malformed request did not fail closed with UNKNOWN."
  }

  $unknownField = Copy-Request -Request $base
  $unknownField.unexpected = "reject"
  $unknown = Invoke-HelperRequest -InputText ($unknownField | ConvertTo-Json -Compress)
  $unknownResponse = $unknown.Output | ConvertFrom-Json
  if ($unknown.ExitCode -ne 2 -or $unknownResponse.status -ne "UNKNOWN") {
    throw "Request with unknown fields did not fail closed."
  }

  $oversized = Invoke-HelperRequest -InputText ('x' * 4096)
  $oversizedResponse = $oversized.Output | ConvertFrom-Json
  if ($oversized.ExitCode -ne 2 -or $oversizedResponse.protocolVersion -ne 1 -or
      $oversizedResponse.status -ne "UNKNOWN") {
    throw "Oversized request did not fail closed with UNKNOWN."
  }

  $trailingText = ($base | ConvertTo-Json -Compress) + "`r`n" + "{}"
  $trailing = Invoke-HelperRequest -InputText $trailingText
  $trailingResponse = $trailing.Output | ConvertFrom-Json
  if ($trailing.ExitCode -ne 2 -or $trailingResponse.protocolVersion -ne 1 -or
      $trailingResponse.status -ne "UNKNOWN") {
    throw "Trailing request data did not fail closed with UNKNOWN."
  }

  Write-Host "Windows process identity protocol smoke tests passed."
}
finally {
  if (-not $probeProcess.HasExited) {
    $probeProcess.StandardInput.Close()
    $probeProcess.WaitForExit()
  }
  if ($probeProcess.ExitCode -ne 0) {
    throw "Native process-time probe exited with code $($probeProcess.ExitCode)"
  }
  $probeProcess.Dispose()
}

# Exit code 259 equals STILL_ACTIVE, so process liveness must use the process
# handle's wait state rather than interpreting the exit code.
$exit259Info = [System.Diagnostics.ProcessStartInfo]::new()
$exit259Info.FileName = $helper
$exit259Info.ArgumentList.Add("--self-test-exit-259")
$exit259Info.UseShellExecute = $false
$exit259Info.CreateNoWindow = $true
$exit259Info.RedirectStandardOutput = $true
$exit259Process = [System.Diagnostics.Process]::Start($exit259Info)
try {
  $exit259Line = $exit259Process.StandardOutput.ReadLine()
  if ([string]::IsNullOrWhiteSpace($exit259Line)) {
    throw "Exit-code-259 probe did not return an identity."
  }
  $exit259Probe = $exit259Line | ConvertFrom-Json
  $exit259Process.WaitForExit()
  if ($exit259Process.ExitCode -ne 259) {
    throw "Expected probe exit code 259, got $($exit259Process.ExitCode)"
  }

  $exitedRequest = [ordered]@{
    protocolVersion = 1
    operation = "query-process-identity"
    platform = "win32"
    pid = [int]$exit259Probe.pid
    expectedStartIdentity = [string]$exit259Probe.expectedStartIdentity
  }
  $exitedResult = Invoke-HelperRequest -InputText ($exitedRequest | ConvertTo-Json -Compress)
  $exitedResponse = $exitedResult.Output | ConvertFrom-Json
  if ($exitedResult.ExitCode -ne 0 -or $exitedResponse.protocolVersion -ne 1 -or
      $exitedResponse.status -ne "DEAD") {
    throw "A process that exited with code 259 was not classified as DEAD."
  }
}
finally {
  $exit259Process.Dispose()
}


# The persistent Job Object guard must own the child process until its stdin
# closes. Closing the guard pipe must terminate the assigned process and its
# descendants.
$guardDescendantPidFile = Join-Path ([System.IO.Path]::GetTempPath()) ("httprunner-job-descendant-" + [guid]::NewGuid().ToString("N") + ".pid")
$guardTargetScript = 'Start-Sleep -Seconds 1; $descendant = Start-Process -PassThru -FilePath "' + "$PSHOME\pwsh.exe" + '" -ArgumentList @("-NoProfile", "-Command", "Start-Sleep -Seconds 60"); Set-Content -LiteralPath "' + $guardDescendantPidFile + '" -Value $descendant.Id; Start-Sleep -Seconds 60'
$guardTargetEncoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($guardTargetScript))
$guardTarget = Start-Process -PassThru -FilePath "$PSHOME\pwsh.exe" -ArgumentList @("-NoProfile", "-EncodedCommand", $guardTargetEncoded)
$guardInfo = [System.Diagnostics.ProcessStartInfo]::new()
$guardInfo.FileName = $helper
$guardInfo.ArgumentList.Add("--contain-process-tree")
$guardInfo.UseShellExecute = $false
$guardInfo.CreateNoWindow = $true
$guardInfo.RedirectStandardInput = $true
$guardInfo.RedirectStandardOutput = $true
$guard = [System.Diagnostics.Process]::Start($guardInfo)
try {
  $guard.StandardInput.WriteLine([string]$guardTarget.Id)
  $guard.StandardInput.Flush()
  $guardResponseLine = $guard.StandardOutput.ReadLine()
  if ([string]::IsNullOrWhiteSpace($guardResponseLine)) {
    throw "Job Object guard did not return an assignment result."
  }
  $guardResponse = $guardResponseLine | ConvertFrom-Json
  if ($guardResponse.protocolVersion -ne 1 -or $guardResponse.status -ne "ASSIGNED") {
    throw "Job Object guard could not assign the child process: $guardResponseLine"
  }
  $descendantDeadline = [DateTime]::UtcNow.AddSeconds(10)
  while ([DateTime]::UtcNow -lt $descendantDeadline -and -not (Test-Path -LiteralPath $guardDescendantPidFile)) {
    Start-Sleep -Milliseconds 50
  }
  if (-not (Test-Path -LiteralPath $guardDescendantPidFile)) {
    throw "Assigned process did not create its descendant."
  }
  $guardDescendantPid = [int](Get-Content -LiteralPath $guardDescendantPidFile -Raw)
  $guard.StandardInput.Close()
  if (-not $guard.WaitForExit(5000) -or $guard.ExitCode -ne 0) {
    throw "Job Object guard did not exit cleanly after its owner pipe closed."
  }
  foreach ($targetPid in @($guardTarget.Id, $guardDescendantPid)) {
    $deadline = [DateTime]::UtcNow.AddSeconds(5)
    do {
      $stillRunning = $null -ne (Get-Process -Id $targetPid -ErrorAction SilentlyContinue)
      if ($stillRunning) { Start-Sleep -Milliseconds 50 }
    } while ($stillRunning -and [DateTime]::UtcNow -lt $deadline)
    if ($stillRunning) {
      throw "Closing the Job Object guard did not terminate process $targetPid."
    }
  }
  Write-Host "Windows Job Object process-tree guard smoke test passed."
}
finally {
  if (-not $guard.HasExited) {
    $guard.Kill()
    $guard.WaitForExit()
  }
  if (-not $guardTarget.HasExited) {
    $guardTarget.Kill()
    $guardTarget.WaitForExit()
  }
  $guard.Dispose()
  $guardTarget.Dispose()
  Remove-Item -LiteralPath $guardDescendantPidFile -Force -ErrorAction SilentlyContinue
}

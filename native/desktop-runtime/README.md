# Native desktop runtime

OS-specific implementations will live here behind the shared desktop contracts.

```text
native/desktop-runtime/
  windows/   Windows UI Automation, capture, controlled input
  darwin/    macOS Accessibility, CoreGraphics, ScreenCaptureKit
```

Implementations must enumerate capabilities and OS permission state, request permissions only through supported OS mechanisms, return structured permission errors, and support cancellation/timeouts where possible. Do not claim support until verified by OS-specific tests. Never bypass OS consent or security controls.

No native control implementation is included in this scaffold.

## Process identity sidecar protocol

The host-side protocol client lives at `packages/httprunner-runtime/src/process-identity-sidecar.mjs` and is now used by the runtime's Windows/macOS process-identity capture path. The helper is resolved only from Electron's packaged `process.resourcesPath/process-identity-helper` directory.

Protocol v1 uses one JSON request on stdin and one JSON response on stdout:

- Capture request: `{ "protocolVersion": 1, "operation": "capture-process-identity", "platform": "win32|darwin", "pid": 123 }`
- Capture response: `{ "protocolVersion": 1, "status": "CAPTURED", "startIdentity": "win-filetime:..." }` on Windows or `darwin-proc:seconds:microseconds` on macOS. Confirmed missing processes return `DEAD`; permission and query failures return `UNKNOWN`.
- Query request: `{ "protocolVersion": 1, "operation": "query-process-identity", "platform": "win32|darwin", "pid": 123, "expectedStartIdentity": "..." }`
- Query response: `{ "protocolVersion": 1, "status": "ALIVE_MATCH|DEAD|UNKNOWN" }`

The client exposes separate capture and query operations; capture accepts only a platform-specific kernel identity token, while query returns ALIVE_MATCH/DEAD/UNKNOWN. The client launches only the absolute helper path supplied by trusted application packaging code, with no arguments, `shell: false`, an empty environment, bounded response size (4096 bytes), and a bounded timeout (default 1500 ms; maximum 10000 ms). It rejects unknown response fields and unsupported protocol versions. Spawn failures, non-zero exit, malformed/oversized output, and timeout all map to `UNKNOWN`.

**Important:** the runtime now calls the capture operation for Windows/macOS lease and lock identity checks. Electron packaging stages the platform helper into `process.resourcesPath/process-identity-helper`; the desktop build workflows compile and stage the correct Windows architecture or a Universal macOS helper before packaging. This code path is not yet validated by the current CI run or a newly built installer. If the helper is absent, cannot execute, times out, or returns an invalid response, identity is `null` and existing lease/lock handling remains conservative. No automatic crash-leftover cleanup is enabled.

## Windows process identity helper — initial implementation

A Windows-only C++17 helper source and CMake target now exist at `windows/process-identity/`. It accepts the protocol-v1 request on stdin, validates the exact bounded request shape and `win-filetime:<decimal>` identity, then opens the PID with `PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE` (the latter is required for waiting on the process handle), compares the process creation FILETIME from `GetProcessTimes`, and uses `WaitForSingleObject(handle, 0)` to distinguish a live process from an exited one. It deliberately does not use `GetExitCodeProcess == STILL_ACTIVE`, because 259 can also be an application's real exit code.

- Matching creation time returns `ALIVE_MATCH`.
- A confirmed `ERROR_INVALID_PARAMETER` from `OpenProcess` (PID does not identify a process) or a different creation time (PID reuse) returns `DEAD`.
- Access denied, unexpected Win32 errors, malformed input, and query failures return `UNKNOWN`.
- The helper accepts both LF and CRLF line endings on stdin, consumes the entire bounded input, and rejects embedded newlines or trailing second-request data. It supports a dedicated `--self-test` switch that reports the current process identity and stays alive until CI closes stdin, plus `--self-test-exit-259` to exercise the exited-process/259 edge case; normal protocol invocation accepts no arguments.
- A PowerShell integration smoke test checks a live identity match, a creation-time mismatch (PID reuse simulation), an absent PID, a process that exited with code 259, malformed and unknown-field requests, and oversized/trailing-input fail-closed behavior.
- A dedicated workflow builds x64 and ARM64 CMake helpers on Windows and macOS and runs platform protocol smoke tests. Desktop packaging workflows also build and stage the matching helper before creating installers.

This is an initial implementation, **not yet accepted**. The workflow must pass on both architectures; further tests must cover inaccessible processes and packaged-helper execution on each platform. The helper is now included by the desktop packaging configuration and called by the runtime identity capture path, but the updated installers still require CI verification. It is not separately signed for production. Automatic crash cleanup remains disabled.


## macOS process identity helper — initial implementation

A macOS-only C++17 helper and CMake target now live at `darwin/process-identity/`. It uses `proc_pidinfo(pid, PROC_PIDTBSDINFO, ...)` to read the kernel-reported process start timestamp and emits the protocol-v1 `darwin-proc:<seconds>:<microseconds>` identity. A matching timestamp returns `ALIVE_MATCH`; a different timestamp (PID reuse) returns `DEAD`; a confirmed `ESRCH` result returns `DEAD`; permission and other query failures return `UNKNOWN`. It does not use PID-only signaling or shell utilities.

The native helper workflow now builds macOS x86_64 on an Intel runner and ARM64 on an Apple Silicon runner, and uploads each binary as a separate artifact. The workflow runs a native self-test and verifies malformed requests fail closed on both architectures; full live-match, PID-reuse, confirmed-exit, and permission-denial integration cases remain outstanding. CI execution is pending, so compilation and smoke-test success are not yet established. Packaging integration, signing/notarization, and crash-recovery race tests remain outstanding. Automatic cleanup remains disabled.


## Windows HttpRunner process-tree guard — initial implementation

The Windows process identity helper also exposes a persistent `--contain-process-tree` mode. It accepts a PID on stdin, creates a private Job Object with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, opens and assigns the target process, then returns `ASSIGNED`. It keeps the Job Object handle alive until stdin reaches EOF; closing the supervisor-to-helper pipe closes the final Job Object handle and asks Windows to terminate the assigned process and its descendants. The runtime supervisor starts this guard for Windows HttpRunner runs when the packaged helper is present, and closes the guard during shutdown. If the helper is unavailable or assignment fails, the supervisor retains the existing `taskkill /T` fallback.

This is an initial containment implementation, not a complete race-free guarantee: HttpRunner starts before the helper can open and assign its PID, so a very fast child could create a descendant in the small interval before assignment. A stronger design would create the target process suspended and assign it before resuming; Node's current spawn path does not provide that primitive. The current native smoke test checks successful assignment and that closing the guard terminates both the assigned process and a descendant started after assignment. Fast-spawn assignment race, nested-job compatibility, helper crash, and packaged Windows end-to-end tests remain outstanding. Do not mark Windows process-tree cleanup accepted until those tests run on Windows x64 and ARM64.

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

The first host-side protocol client now lives at `packages/httprunner-runtime/src/process-identity-sidecar.mjs`. It is intentionally not wired into workflow overlay recovery.

Protocol v1 uses one JSON request on stdin and one JSON response on stdout:

- Capture request: `{ "protocolVersion": 1, "operation": "capture-process-identity", "platform": "win32|darwin", "pid": 123 }`
- Capture response: `{ "protocolVersion": 1, "status": "CAPTURED", "startIdentity": "win-filetime:..." }` on Windows or `darwin-proc:seconds:microseconds` on macOS. Confirmed missing processes return `DEAD`; permission and query failures return `UNKNOWN`.
- Query request: `{ "protocolVersion": 1, "operation": "query-process-identity", "platform": "win32|darwin", "pid": 123, "expectedStartIdentity": "..." }`
- Query response: `{ "protocolVersion": 1, "status": "ALIVE_MATCH|DEAD|UNKNOWN" }`
- Response: `{ "protocolVersion": 1, "status": "ALIVE_MATCH|DEAD|UNKNOWN" }`

The client exposes separate capture and query operations; capture accepts only a platform-specific kernel identity token, while query returns ALIVE_MATCH/DEAD/UNKNOWN. The client launches only the absolute helper path supplied by trusted application packaging code, with no arguments, `shell: false`, an empty environment, bounded response size (4096 bytes), and a bounded timeout (default 1500 ms; maximum 10000 ms). It rejects unknown response fields and unsupported protocol versions. Spawn failures, non-zero exit, malformed/oversized output, and timeout all map to `UNKNOWN`.

**Important:** the JavaScript transport client is not yet wired into workflow overlay recovery. Windows x64/ARM64 helper builds and the x64 protocol smoke test have passed CI; ARM64 is build-verified but not yet runtime-tested. A macOS helper implementation now has an x64/ARM64 build matrix and a protocol smoke-test step. The macOS workflow is pending runner execution, so neither architecture is yet build- or runtime-verified. No helper is bundled into installers, and no crash-leftover cleanup is enabled.

## Windows process identity helper — initial implementation

A Windows-only C++17 helper source and CMake target now exist at `windows/process-identity/`. It accepts the protocol-v1 request on stdin, validates the exact bounded request shape and `win-filetime:<decimal>` identity, then opens the PID with `PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE` (the latter is required for waiting on the process handle), compares the process creation FILETIME from `GetProcessTimes`, and uses `WaitForSingleObject(handle, 0)` to distinguish a live process from an exited one. It deliberately does not use `GetExitCodeProcess == STILL_ACTIVE`, because 259 can also be an application's real exit code.

- Matching creation time returns `ALIVE_MATCH`.
- A confirmed `ERROR_INVALID_PARAMETER` from `OpenProcess` (PID does not identify a process) or a different creation time (PID reuse) returns `DEAD`.
- Access denied, unexpected Win32 errors, malformed input, and query failures return `UNKNOWN`.
- The helper accepts both LF and CRLF line endings on stdin, consumes the entire bounded input, and rejects embedded newlines or trailing second-request data. It supports a dedicated `--self-test` switch that reports the current process identity and stays alive until CI closes stdin, plus `--self-test-exit-259` to exercise the exited-process/259 edge case; normal protocol invocation accepts no arguments.
- A PowerShell integration smoke test checks a live identity match, a creation-time mismatch (PID reuse simulation), an absent PID, a process that exited with code 259, malformed and unknown-field requests, and oversized/trailing-input fail-closed behavior.
- A new workflow attempts x64 and ARM64 CMake builds on Windows and runs the protocol smoke test.

This is an initial implementation, **not yet accepted**. The workflow must pass on both architectures; further tests must cover exited PID, inaccessible process, oversized input, and helper packaging. The helper is not yet bundled into Electron installers, signed for production, or called by the Workbench. The macOS implementation and its current verification status are documented in the section below. Automatic crash cleanup remains disabled.


## macOS process identity helper — initial implementation

A macOS-only C++17 helper and CMake target now live at `darwin/process-identity/`. It uses `proc_pidinfo(pid, PROC_PIDTBSDINFO, ...)` to read the kernel-reported process start timestamp and emits the protocol-v1 `darwin-proc:<seconds>:<microseconds>` identity. A matching timestamp returns `ALIVE_MATCH`; a different timestamp (PID reuse) returns `DEAD`; a confirmed `ESRCH` result returns `DEAD`; permission and other query failures return `UNKNOWN`. It does not use PID-only signaling or shell utilities.

The native helper workflow now builds macOS x86_64 on an Intel runner and ARM64 on an Apple Silicon runner, and uploads each binary as a separate artifact. The workflow runs a native self-test and verifies malformed requests fail closed on both architectures; full live-match, PID-reuse, confirmed-exit, and permission-denial integration cases remain outstanding. CI execution is pending, so compilation and smoke-test success are not yet established. Packaging integration, signing/notarization, and crash-recovery race tests remain outstanding. Automatic cleanup remains disabled.

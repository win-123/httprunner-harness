# Native desktop runtime

OS-specific implementations will live here behind `@aidos/contracts`.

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

- Request: `{ "protocolVersion": 1, "operation": "query-process-identity", "platform": "win32|darwin", "pid": 123, "expectedStartIdentity": "..." }`
- Response: `{ "protocolVersion": 1, "status": "ALIVE_MATCH|DEAD|UNKNOWN" }`

The client launches only the absolute helper path supplied by trusted application packaging code, with no arguments, `shell: false`, an empty environment, bounded response size (4096 bytes), and a bounded timeout (default 1500 ms; maximum 10000 ms). It rejects unknown response fields and unsupported protocol versions. Spawn failures, non-zero exit, malformed/oversized output, and timeout all map to `UNKNOWN`.

**Important:** this is only the JavaScript transport/protocol boundary. No Windows or macOS native helper executable exists yet; no process identity has been queried by this client in production; and no crash-leftover cleanup is enabled. The helper must be implemented and tested independently on Windows x64/ARM64 and macOS x64/ARM64 before integration.

## Windows process identity helper — initial implementation

A Windows-only C++17 helper source and CMake target now exist at `windows/process-identity/`. It accepts the protocol-v1 request on stdin, validates the exact bounded request shape and `win-filetime:<decimal>` identity, then opens the PID with `PROCESS_QUERY_LIMITED_INFORMATION` and compares the process creation FILETIME from `GetProcessTimes`.

- Matching creation time returns `ALIVE_MATCH`.
- A confirmed `ERROR_INVALID_PARAMETER` from `OpenProcess` (PID does not identify a process) or a different creation time (PID reuse) returns `DEAD`.
- Access denied, unexpected Win32 errors, malformed input, and query failures return `UNKNOWN`.
- The helper supports a dedicated `--self-test` switch used only by CI to exercise the native process-time API; normal protocol invocation accepts no arguments.
- A new workflow attempts x64 and ARM64 CMake builds on Windows and runs the native API smoke test.

This is an initial implementation, **not yet accepted**. The workflow must pass on both architectures; protocol-level tests must cover live PID match, exited PID, PID reuse, inaccessible process, malformed/oversized input, and helper packaging. The helper is not yet bundled into Electron installers, signed for production, or called by the Workbench. macOS remains unimplemented. Automatic crash cleanup remains disabled.

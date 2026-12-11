> Release acceptance matrix, evidence rules, platform gates and phased roadmap: [compatibility acceptance plan](compatibility-acceptance-plan.md). Use that document as the authoritative checklist; entries marked implemented are not automatically verified.

# HttpRunner compatibility contract

HttpRunner Harness must preserve HttpRunner as the authoritative execution engine. The GUI is a new front end and orchestration surface, not a replacement implementation.

## Capabilities to preserve

| Capability | HttpRunner Harness treatment |
|---|---|
| HTTP/HTTPS, HTTP/2, WebSocket, RPC and API test workflows supported by the pinned hrp release | API workspace and testcase editor |
| YAML, JSON, GoTest and supported conversion formats | Import, edit, export, and round-trip tests |
| Browser UI automation | Browser workspace, screenshot/timeline, run controls |
| Android/iOS/Harmony automation | Device workspace when supported by installed runtime/device |
| Load/performance execution | Run configuration, progress, metrics, report links |
| Plugin/custom functions | Preserve upstream plugin mechanism and document discovery |
| MCP server and MCP tools | Discover dynamically; do not hard-code tool inventory |
| CLI commands and CI usage | Keep CLI available; expose command preview and execution metadata |
| HTML/JSON logs and reports | Link and preview original artifacts; do not replace source reports |

The exact feature set depends on the pinned HttpRunner version and installed optional dependencies. Capability discovery at runtime is authoritative.

## Adapter rules

- Invoke `hrp` using process APIs with an argument array, never shell-string interpolation.
- Support application-managed runtime locations and version detection.
- Discover MCP tools and their JSON schemas at startup.
- Preserve original testcase files; do not rewrite files unless the user requests it.
- Keep unknown YAML/JSON fields during visual editing where possible; otherwise warn and prevent lossy save.
- Store stdout/stderr safely with redaction and output-size limits.
- Apply timeouts and cancellation; report when an upstream operation cannot be interrupted.
- Return links/paths to native HttpRunner reports and artifacts.
- Keep CLI and CI flows independent of the desktop app.

## Compatibility test matrix

For each supported HttpRunner release:
- Import representative API, browser, mobile, and load-test projects.
- Parse and re-export YAML/JSON without losing unknown fields.
- Run a safe API smoke testcase through CLI.
- Start MCP server and dynamically enumerate tools.
- Invoke one safe MCP tool and validate structured output.
- Verify error, timeout, cancellation, and process-exit behavior.
- Verify report/artifact discovery.

Do not claim full compatibility until the matrix is executed on Windows and macOS.

## Windows x86 (32-bit) support status

Windows x86 is **not a supported desktop target** in the current release line.

The checked-in build configuration currently targets Windows x64 and ARM64 only:
- `.github/workflows/desktop-dev-build.yml` builds `win32-x64` and `win32-arm64` HttpRunner runtimes and matching desktop installers.
- `.github/workflows/desktop-build.yml` packages Windows x64 and ARM64 installers.
- `electron-builder.yml` declares Windows x64 and ARM64 NSIS architectures.
- The managed runtime release matrix publishes `win32-x64` and `win32-arm64`, not `windows/386`.

A 32-bit Windows desktop build would require a coordinated, separately tested target:
- Electron must be pinned to a release that publishes `win32-ia32` binaries (Electron 43.x or earlier); Electron 44 and later do not publish Windows ia32 binaries.
- The desktop packaging configuration and CI must explicitly request `--ia32`.
- The HttpRunner Go CLI must be built as `GOOS=windows GOARCH=386 CGO_ENABLED=0` and included in a signed runtime manifest with an unambiguous architecture identifier.
- The packaged application, runtime manager, updater/download path, and installer must all be tested on a real 32-bit Windows host.

This is not currently a recommended production target: Electron 43.x is the final Electron line with prebuilt Windows ia32 binaries and its support is scheduled to end in January 2027. Do not downgrade or pin the main desktop application to Electron 43 solely to produce an x86 installer without an explicit product decision accepting that short support window.

Until all gates above are met, describe Windows x86 as unsupported; do not label an x64 installer as x86-compatible. The web workbench is a separate deployment mode and must be evaluated against the host OS/runtime architecture independently.

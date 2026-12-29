# HttpRunner compatibility contract

httprunner-harness must preserve HttpRunner as the authoritative execution engine. The GUI is a new front end and orchestration surface, not a replacement implementation.

## Capabilities to preserve

| Capability | httprunner-harness treatment |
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

## Pinned upstream source

- Repository: `https://github.com/httprunner/httprunner`
- Source commit: `47996ed22fb19dd911e382002cceb898a2897f06` (immutable build input recorded in `runtime.lock.json`).
- This is a pinned v5 source snapshot, not a published v5.0 release; the public Releases page currently lists v4.3.6 as its latest formal release.
- The Go-based `hrp run`, converters, browser/UI automation, and MCP commands do not require a user-installed Go or Python runtime. The optional `pytest` compatibility command invokes the Python ecosystem and is not a prerequisite for the Go execution path.

## Runtime integrity

At startup the workbench validates the bundled executable against its runtime manifest and SHA-256 checksum. A missing, mismatched, or modified binary is treated as unavailable; it is never silently replaced by a global `hrp` command. `HRP_BIN` remains an explicit development-only override.

## Adapter rules

- Invoke `hrp` using process APIs with an argument array, never shell-string interpolation.
- Support configured executable paths and version detection.
- Discover MCP tools and their JSON schemas at startup.
- Preserve original testcase files; do not rewrite files unless the user requests it.
- Keep unknown YAML/JSON fields during visual editing where possible; otherwise warn and prevent lossy save.
- Store stdout/stderr safely with redaction and output-size limits.
- Apply timeouts and cancellation; report when an upstream operation cannot be interrupted.
- Return links/paths to native HttpRunner reports and artifacts.
- Keep CLI and CI flows independent of the desktop app.

## Current implementation and acceptance status

- Implemented: local workbench `hrp run` execution, YAML/JSON file discovery, JSON log mode, HTML report and run option flags, live stdout/stderr streaming, cancellation endpoint, and runtime SHA-256 validation.
- CI acceptance: unit/structure checks and cross-platform Go binary builds. A local HTTP server smoke test now exercises both YAML and JSON API testcases against the Linux Go binary; its result is tracked in the runtime workflow.
- Not yet accepted: Windows/macOS native execution, full UI/browser/mobile/performance workflows, HAR request filtering before conversion, MCP tool discovery/invocation from the Workbench, and desktop installer embedding.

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

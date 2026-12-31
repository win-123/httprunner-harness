# HttpRunner compatibility contract

httprunner-harness must preserve HttpRunner as the authoritative execution engine. The GUI is a new front end and orchestration surface, not a replacement implementation.

## Capabilities to preserve

| Capability | httprunner-harness treatment |
|---|---|
| HTTP/HTTPS, HTTP/2, WebSocket, RPC and API test workflows supported by the pinned hrp source | API workspace and testcase execution |
| YAML and JSON testcase formats | Discovery, execution, HAR conversion output, and smoke coverage |
| Browser UI automation | Preserve upstream runtime capability; full Workbench workflow remains open |
| Android/iOS/Harmony automation | Preserve upstream capability where supported by runtime/device; Workbench UI remains open |
| Load/performance execution | Preserve upstream capability; dedicated UI and acceptance remain open |
| Plugin/custom functions | Preserve upstream plugin mechanism; app-level management remains open |
| MCP server and MCP tools | Workspace-scoped JSON config path validation and CLI argument mapping implemented; live server/tool integration remains open |
| CLI commands and CI usage | Keep CLI available; Workbench invokes the bundled runtime with argument arrays |
| HTML/JSON logs and reports | JSON log mode, HTML report option, and API smoke checks implemented; complete artifact browser remains open |

The exact feature set depends on the pinned HttpRunner source and installed optional dependencies. Do not infer that every upstream capability has a complete visual UI.

## Pinned upstream source

- Repository: `https://github.com/httprunner/httprunner`
- Source commit: `47996ed22fb19dd911e382002cceb898a2897f06` (immutable build input recorded in `runtime.lock.json`).
- This is a pinned v5 source snapshot, not a published v5.0 release. Do not label it as an official published HttpRunner 5.0 release.
- The Go-based `hrp run`, converters, browser/UI automation, and MCP commands do not require a user-installed Go or Python runtime. The optional `pytest` compatibility command invokes the Python ecosystem and is not a prerequisite for the Go execution path.

## Runtime integrity

At startup the Workbench validates the bundled executable against its runtime manifest and SHA-256 checksum. A missing, mismatched, or modified binary is treated as unavailable; it is never silently replaced by a global `hrp` command. `HRP_BIN` remains an explicit development-only override.

## Implemented integration surface

- Invoke `hrp` using process APIs with an argument array, never shell-string interpolation.
- Discover YAML, YML, and JSON testcase files in the selected workspace.
- Run testcases with controlled options, environment profiles, optional HTTP proxy, live stdout/stderr streaming, and cancellation.
- Preserve original testcase files; HAR conversion previews requests, supports filtering and selection, and converts only selected requests to YAML or JSON.
- Validate optional MCP config paths as workspace-relative JSON files; reject traversal, absolute paths, symlink escapes, invalid JSON, non-object JSON, and files larger than 1 MiB; pass the validated relative path through `--mcp-config`.
- Keep CLI and CI flows independent of the desktop app.

## Current implementation and acceptance status

- **Accepted by CI:** unit/structure checks; four-target Go runtime builds (macOS arm64, macOS x64, Windows x64, Linux x64); runtime manifest/artifact verification; real Linux execution of YAML and JSON API testcases against the bundled Go binary. The MCP config PR's merge workflow is [52892798005](https://github.com/win-123/httprunner-harness/actions/runs/52892798005), with all jobs successful.
- **Implemented but not fully accepted:** Electron packaging workflows; HAR preview/filter/select/convert; environment profiles, run options and HTTP proxy; workspace-scoped MCP config selection and CLI argument mapping.
- **Still open:** launching an MCP server from the Workbench, dynamic tool/schema discovery and safe tool invocation; physical/virtual Windows and macOS runtime execution; full browser/mobile/performance workflows; broad format and optional-dependency compatibility matrix; complete report/artifact discovery.

## Compatibility test matrix

For each supported HttpRunner source snapshot:
- Import representative API, browser, mobile, and load-test projects.
- Parse and re-export YAML/JSON without losing unknown fields.
- Run safe API smoke testcases through the bundled CLI.
- Start the MCP server and dynamically enumerate tools.
- Invoke one safe MCP tool and validate structured output.
- Verify error, timeout, cancellation, and process-exit behavior.
- Verify report/artifact discovery.
- Execute platform-specific tests on Windows and macOS hosts, not only cross-compilation.

Do not claim full compatibility until the matrix is executed and recorded for each supported platform and capability.

# HttpRunner compatibility contract

httprunner-harness must preserve HttpRunner as the authoritative execution engine. The GUI is a new front end and orchestration surface, not a replacement implementation.

## Capabilities to preserve

| Capability | httprunner-harness treatment |
|---|---|
| HTTP/HTTPS, HTTP/2, WebSocket, RPC and API test workflows supported by the pinned hrp source | API workspace and testcase execution |
| YAML and JSON testcase formats | Discovery, execution, bidirectional native JSON↔YAML conversion, HAR/Postman/cURL conversion output, and smoke coverage |
| Browser UI automation | HttpRunner BrowserDriver dependency identified; loopback readiness diagnostic implemented; compatible Browser Agent/browser/driver packaging and full Workbench workflow remain open |
| Android/iOS/Harmony automation | Preserve upstream capability where supported by runtime/device; Workbench UI remains open |
| Load/performance execution | Not available in the pinned HttpRunner 5.0 CLI snapshot: `cmd/cli/main.go` does not register `boom`; Workbench entry is disabled rather than invoking an unsupported command |
| Plugin/custom functions | Preserve upstream plugin mechanism; app-level management remains open |
| MCP server and MCP tools | Real stdio JSON-RPC server integration, initialization, paginated tool discovery, schema display, tool invocation, screenshot image rendering, destructive-operation confirmation, and shutdown cleanup implemented; target-device acceptance remains open |
| CLI commands and CI usage | Keep CLI available; Workbench invokes the bundled runtime with argument arrays |
| HTML/JSON logs and reports | JSON log mode, HTML report option, API smoke checks, and Workbench report/artifact browser implemented; representative real-run coverage remains open |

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
- Preserve original testcase files; HAR conversion previews requests, supports filtering and selection, and converts only selected requests to YAML or JSON. Postman Collection JSON and complete one-command-per-line cURL input are converted by the bundled native `hrp convert` command to YAML or JSON in an isolated temporary directory; the generated testcase is downloaded and is never executed automatically. Existing HttpRunner JSON/YAML testcases can also be converted in either direction through the bundled native `hrp convert` command. The Workbench resolves the selected file within the workspace (rejecting path traversal and symlink escapes), enforces a 5 MiB source limit, converts in an isolated temporary directory, and downloads the result without modifying or executing the source.
- Validate optional MCP config paths as workspace-relative JSON files; reject traversal, absolute paths, symlink escapes, invalid JSON, non-object JSON, and files larger than 1 MiB; pass the validated relative path through `--mcp-config`.
- Start the pinned HttpRunner MCP server as a managed stdio child process and perform the MCP initialize/initialized handshake.
- Expose paginated `tools/list` discovery, tool schemas, and `tools/call` invocation through the Workbench integration. Validate arguments against the discovered schema before sending a call, including object/array/primitive types, required properties, enum/const, additional properties, basic size/range constraints, and structural deep equality for nested object/array constants and enum values. The current validator intentionally supports a documented subset of JSON Schema; unsupported validation keywords (for example `pattern`, `$ref`, `anyOf`, and `oneOf`) fail closed rather than being silently ignored. This is not full JSON Schema conformance.
- Render validated PNG/JPEG/WebP image content returned by MCP tools; cap image payload size and safely render accompanying text.
- Require explicit confirmation for destructive MCP operations (`app_install`, `app_uninstall`, `app_clear`, and `app_terminate`).
- Stop the MCP child on Workbench server close, standalone SIGINT/SIGTERM, and Electron shutdown/restart; concurrent shutdown calls share cleanup.
- Discover timestamped HttpRunner `results/` run folders, parse `hrp_summary.json`, and expose allowlisted HTML/JSON/log/image/download artifacts in the Workbench. Reject path traversal and symlink escapes, cap artifact size, and sandbox HTML report rendering.
- Keep CLI and CI flows independent of the desktop app.
- Do not expose a load-test action unless the pinned CLI registers a supported command. The pinned source snapshot's `cmd/cli/main.go` does not register `boom`; its generated `hrp_boom` documentation is stale relative to the actual CLI. Workbench disables load testing and rejects direct `mode: boom` API requests with a clear compatibility error.
- Add a loopback-only Browser Agent TCP readiness diagnostic (`GET /api/browser/status`) for the pinned BrowserDriver default port; it deliberately does not create sessions or claim browser/driver readiness (PR [#23](https://github.com/win-123/httprunner-harness/pull/23)).
- The pinned BrowserDriver's `SetupPortForward(8093)` replaces the Go HTTP client's dialer so its requests connect to local `localhost:8093`; it does not start, install, or forward to a remote Browser Agent. `CreateBrowser` separately sends `POST /api/v1/create_browser` with JSON `{timeout, size?: {width, height}}` and expects `{code: 0, msg, data: {context_id}}`. Session teardown uses `DELETE /api/v1/context/{context_id}`. Network capture opens `ws://localhost:8093/websocket_net_listen` and sends `{"type":"create_net_listener","context_id":"..."}`. Browser actions use custom `/api/v1/{context_id}/...` routes (including `ui/page_launch`, `ui/page_close`, `ui/tap`, `ui/drag`, `ui/scroll`, `ui/input`, `ui/keyboard`, `ui/back`, `ui/hover`, `ui/double_tap`, `ui/upload`, `ui/page/action`, `ui/right_click`, `stub/login`, `stub/source`, `screenshot`, `window_size`, `set_headers`, and `element_text`), plus `ui/element_exist`. These are HttpRunner-specific routes, not proof of generic WebDriver compatibility.

## Current implementation and acceptance status

- **Accepted by CI:** unit/structure checks; four-target Go runtime builds (macOS arm64, macOS x64, Windows x64, Linux x64); runtime manifest and SHA-256 artifact verification; real YAML and JSON API testcase execution using the bundled Go runtime.
- **Accepted on four native hosts:** PR [#20](https://github.com/win-123/httprunner-harness/pull/20) merged as `8e1f3735cdbb0e2d37b447f782ebeb4f07e47eb4`. Workflow [#158](https://github.com/win-123/httprunner-harness/actions/runs/52912141349) passed on Linux x64, Windows x64, macOS Intel, and macOS Apple Silicon. Each native runner downloaded its matching runtime, verified the manifest/checksums, and executed the Workbench E2E smoke suite against the bundled runtime. The suite covers YAML/JSON, HAR conversion, variables, environment profiles, run options, and HTTP proxy forwarding. **Postman/cURL conversion is also accepted on all four native hosts:** PR [#28](https://github.com/win-123/httprunner-harness/pull/28) merged as `c33c069e34affb019fe13c1bbc60d39c764044e4`; [workflow #195](https://github.com/win-123/httprunner-harness/actions/runs/52921108695) passed native Postman-to-YAML and cURL-to-JSON conversion, followed by execution of both generated cases against a local fixture service. This is host-native Workbench/API evidence; it is not a claim of full Electron UI, browser/mobile, or physical-device acceptance.
- **MCP integration implemented and CI-validated:** server lifecycle, JSON-RPC handshake, tool discovery/invocation, destructive-operation confirmation, screenshot image handling, and shutdown cleanup. Relevant merged changes: [PR #11](https://github.com/win-123/httprunner-harness/pull/11), [PR #12](https://github.com/win-123/httprunner-harness/pull/12), [PR #13](https://github.com/win-123/httprunner-harness/pull/13), [PR #14](https://github.com/win-123/httprunner-harness/pull/14). The workflow [#158](https://github.com/win-123/httprunner-harness/actions/runs/52912141349) also passed real MCP stdio initialize and dynamic tool discovery in the runtime verification job. Target-device acceptance remains open.
- **Report/artifact browser implemented and CI-validated:** [PR #17](https://github.com/win-123/httprunner-harness/pull/17) merged; [PR #19](https://github.com/win-123/httprunner-harness/pull/19) added real generated-report browser E2E. Workflow [#158](https://github.com/win-123/httprunner-harness/actions/runs/52912141349) passed the real report-browser smoke against a generated HttpRunner run, including summary JSON, HTML report sandboxing, log retrieval, and traversal rejection. Four-platform Workbench E2E also passed.
- **Implemented but not fully accepted:** Electron packaging workflows; full visual/interactive desktop acceptance on Windows/macOS; MCP end-to-end operation on physical target devices; report/artifact behavior with representative real customer projects and long-running runs.
- **Browser Agent dependency gap (confirmed from pinned source):** The `httprunner/seed-runner` repository currently exists but is empty (GitHub reports an empty repository); the `httprunner/uixt` repository is an older UI extension library and does not contain the Browser Agent service. The pinned HttpRunner client contract is recorded above. Public-source discovery has not identified a verifiable, redistributable implementation of that service. Do not substitute Selenium, Playwright, or another agent unless it implements and passes this exact contract. Browser automation remains unaccepted until the service source/license, browser/driver versions, bundled startup/shutdown, session lifecycle, and real page-operation E2E are verified on Windows and macOS.
- **Still open:** complete browser automation workflows; mobile automation workflows on representative devices; load/performance workflows and reporting; broad format and optional-dependency compatibility matrix; plugin/custom-function management; end-to-end lifecycle/error/timeout/cancellation acceptance for browser/mobile/performance paths.

## Compatibility test matrix

For each supported HttpRunner source snapshot:
- Import representative API, browser, mobile, and load-test projects.
- Parse and re-export YAML/JSON without losing unknown fields.
- Run safe API smoke testcases through the bundled CLI on each supported host.
- Start the MCP server and dynamically enumerate tools.
- Invoke one safe MCP tool and validate structured output.
- Verify discovered tool input-schema validation (valid arguments, required fields, type/range/enum failures, nested object const/enum equality, and unsupported keywords), image payload validation, and destructive-operation confirmation.
- Verify error, timeout, cancellation, shutdown, and process-exit behavior.
- Generate a representative test run and verify summary, HTML report, logs, and attachments are discoverable and viewable.
- Execute platform-specific tests on Windows and macOS hosts, not only cross-compilation.
- Exercise browser, mobile, and performance workflows separately; API/Workbench smoke success must not be treated as acceptance of these capabilities.

Do not claim full compatibility until the matrix is executed and recorded for each supported platform and capability.

## Registered CLI command inventory (pinned source audit)

The command inventory below is taken from `cmd/cli/main.go` at the exact source commit above. It records command registration, not a claim that every command has a complete Workbench UI.

| Registered command | Current Workbench treatment | Acceptance / dependency status |
|---|---|---|
| `hrp run` | Native API testcase execution with managed runtime, workspace, environment, run options, proxy, streaming and cancellation | Core YAML/JSON execution accepted in four-host native E2E |
| `hrp convert` | HAR, Postman, cURL and HttpRunner YAML/JSON conversion | HAR/Postman/cURL and bidirectional YAML/JSON conversion implemented; generated cases have native execution coverage |
| `hrp report` | Report/artifact discovery and browser | Summary/HTML/log/artifact browser implemented; broader representative project acceptance remains open |
| `hrp mcp-server` | Managed stdio MCP child process | Initialize, paginated discovery, tool calls and lifecycle implemented; extended error/timeout/pagination regression suite merged and four-platform native E2E accepted (PR #38) |
| `hrp mcp-host` | No complete host orchestration UI claimed | Not accepted as a user-facing workflow; requires a separate host/client workflow assessment |
| `hrp build` | No Workbench build UI; upstream `debugtalk.py` build invokes `python3 -m py_compile`, while `debugtalk.go` invokes `go version`, `go mod init/get/tidy`, and `go build` | Not accepted: these are host toolchain dependencies and must be replaced with app-managed, isolated toolchains before enabling the workflow |
| `hrp pytest` | Not exposed as a default execution path | Python ecosystem / virtual-environment dependency; only consider after app-managed Python runtime and isolation are designed |
| `hrp scaffold` | No Workbench project-generation workflow | `--empty` and `--ignore-plugin` only create templates; default Python plugin setup provisions a Python venv and installs `funppy`/`httprunner`; `--go` requires a Go SDK. Not accepted until generated projects can run with app-managed dependencies |
| `hrp server` | Workbench has its own localhost API service | Avoid launching a duplicate server; assess whether upstream server capabilities need explicit proxying or replacement |
| `hrp wiki` | Documentation reference only | Not a test execution capability; no dedicated UI integration required |
| `hrp android` / `hrp adb` | No complete device workflow claimed | Device discovery, ADB lifecycle, permissions and real-device E2E remain open |
| `hrp ios` | No complete device workflow claimed | macOS/Xcode/device dependency and real-device E2E remain open |

The pinned CLI source registers the commands above. It does **not** register `boom`; generated or stale documentation mentioning `hrp boom` must not be treated as executable support. Workbench rejects the unsupported mode rather than invoking a nonexistent command.

### CLI acceptance rules

- Every UI action must map to a command actually registered by the pinned source and supported by the bundled runtime for the target platform.
- Commands with external toolchain or device dependencies (`pytest`, `build`, Android/iOS) must not silently require users to install global tools. They remain unavailable in the default workflow until dependencies are app-managed or a clearly isolated optional setup is accepted.
- `mcp-host`, `server`, `scaffold`, and `wiki` need explicit product decisions before being presented as completed Workbench features.
- A command being registered upstream is not equivalent to being integrated, tested, or accepted in httprunner-harness.


### Build and scaffold dependency audit

The pinned upstream implementation was inspected directly at source commit
`47996ed22fb19dd911e382002cceb898a2897f06`:

- `hrp build plugin/debugtalk.py` runs Python 3 bytecode compilation before generating the plugin wrapper. It therefore depends on a working Python 3 interpreter even though the HttpRunner execution engine itself is a bundled Go binary.
- `hrp build plugin/debugtalk.go` generates a Go wrapper and then invokes the Go toolchain (`go version`, potentially `go mod init`, `go get`, `go mod tidy`, and `go build`). The Go compiler and module downloads are not included in the current `hrp` runtime bundle.
- `hrp scaffold <name>` with the default Python plugin copies `debugtalk.py` and calls the Python venv helper to provision `funppy` and `httprunner`. The `--go` variant checks for a Go SDK. `--empty` and `--ignore-plugin` avoid those plugin setup paths, but still only generate templates; they do not establish that the generated project can execute all included examples.
- The current four-platform runtime workflow packages only the compiled `hrp` executable, its manifest/checksum, and Windows timezone data. It does not package a Python interpreter, virtual-environment manager, Go compiler, module cache, or offline dependency mirror.

Accordingly, this project must not expose `hrp build` or plugin-enabled `hrp scaffold`
as ready-to-use Workbench actions while they would violate the product requirement
that colleagues need no separately installed Python/Go toolchain. A future implementation
must use app-managed toolchains with pinned versions, isolated per-workspace caches,
network/offline behavior, cancellation, output limits, and native four-platform tests.
The simpler `scaffold --empty`/ `--ignore-plugin` paths may be considered separately,
but require a Workbench flow and execution acceptance for the generated project.

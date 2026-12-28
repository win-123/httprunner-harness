# HttpRunner 5.0 compatibility coverage matrix

## Baseline

- Upstream repository: `httprunner/httprunner`
- Version: `v5.0.0-250818`
- Pinned source commit: `47996ed22fb19dd911e382002cceb898a2897f06`
- Harness branch at audit: `feature/r2-embedded-mcp`
- Latest real-engine evidence (2026-12-23): Linux workflow [#51250142739](https://github.com/win-123/httprunner-harness/actions/runs/51250142739) passed for Harness commit `fb98e57cc3a8ca3c4eeef34bf9abf0f02f115bcb`; native Windows/macOS workflow [#51236870069](https://github.com/win-123/httprunner-harness/actions/runs/51236870069) and the preceding Linux workflow [#51236870088](https://github.com/win-123/httprunner-harness/actions/runs/51236870088) passed for commit `7fbbb16eaee6c2db6741f264c3389511876da17c`. The latest Linux run explicitly accepted the new `hrp run` directory and multiple-positional-path fixture.

This matrix separates upstream capability, Harness wiring, and evidence from a real pinned HttpRunner process. A command appearing in the CLI registry is not proof that every option or workflow has passed acceptance.

## Status definitions

- **Real-engine passed**: the checked-in integration workflow executes the pinned native `hrp` binary and asserts the behavior.
- **Connected / partial acceptance**: Harness has a concrete integration path and some automated checks, but full behavior or real device execution is not accepted.
- **Not yet verified**: upstream contains the capability, but this repository's real-engine suite does not currently exercise it.
- **Fixture implemented; CI evidence pending**: a deterministic real-engine acceptance fixture is checked in, but its latest successful workflow result has not yet been confirmed.
- **Not exposed as one-shot**: the command is deliberately routed through a managed-service lifecycle or is not in the one-shot allowlist.

## Capability matrix

| HAR conversion — pre-conversion request selection | HAR 1.2 stores captured requests in `log.entries` | Workbench now previews a safe request inventory; users can filter by URL/host, method and suggested resource/noise classes, select/deselect visible entries, or select suggested entries. OPTIONS/static/known analytics requests are suggestions only and remain manually selectable. Server validates the workspace-relative HAR path, caps files at 20 MiB, binds the selection to the previewed source SHA-256 to reject stale previews, builds a temporary filtered HAR preserving metadata/order, sends only selected entries to native `hrp convert`, passes cleanup ownership into the queued run before it can start, and removes the temporary file after command completion or synchronously if task startup fails. HAR reads enforce the 20 MiB limit after reading as well as before. | UI, preview route and selected-entry conversion committed on `audit/cli-compatibility`; GitHub Actions execution pending; end-to-end runtime acceptance not yet verified |

| HttpRunner capability | Upstream evidence | Harness integration / current evidence | Status |
|---|---|---|---|
| CLI runtime and version health | `cmd/cli`, `hrp -v` | Signed manifest install and real `hrp -v` check in native integration | Real-engine passed |
| API testcase execution | `run`, JSON/YAML testcase formats | Real JSON/YAML runs, request serialization, assertions, extraction, local HTTP server | Real-engine passed for listed fixtures |
| Native testcase interchange — JSON ↔ YAML | Upstream `convert --from-json --to-yaml` and `--from-yaml --to-json` | `verify-engine-integration.mjs` converts a hand-authored JSON testcase to YAML and back, then executes both converted artifacts; the fidelity fixture asserts Unicode query/header/body values, multiline strings, nested objects/arrays, booleans, null and numeric types across direct JSON execution and both converted artifacts; a second JSON/YAML variable-injection fixture also executes both directions | Historical Linux and native Windows real-engine passed in #51041116894 / #51041116923; expanded typed-value fixture is committed on `audit/cli-compatibility` and awaits CI; macOS native confirmation pending |
| HTTP request features | Request model and HTTP runner | Query, headers, cookies, JSON, URL-encoded form, multipart upload, download, response metadata | Real-engine passed for listed fixtures |
| HTTP/2 protocol | `Request.HTTP2`, dedicated `http2.Transport`, TLS ALPN negotiation | Deterministic local TLS server built from the pinned upstream Go module; real `http2: true` testcase asserts negotiated protocol, method, query, header and JSON body | Windows native-engine passed; macOS pending (job queued) |
| Authentication | HTTP request auth/header support | Bearer and Basic Authorization interpolation fixtures | Real-engine passed for listed fixtures |
| Variables and environments | Config, testcase and parameter engine | YAML/JSON variables, .env precedence, extraction, workflow variable injection | Real-engine passed for listed fixtures |
| Parameterization | Parameters iterator | Cartesian product, iteration limit, variable precedence, unique and mixed unique/random fixtures | Real-engine passed for listed fixtures |
| Hooks and custom functions | Plugin / hook support | Isolated project Python environment, custom Python function, setup/teardown ordering | Real-engine passed for listed fixtures |
| Workflow orchestration | Harness workflow runner around upstream runs | Multi-step login/token reuse, cancellation, timeout and temporary-overlay cleanup | Connected; listed workflow fixtures passed |
| WebSocket protocol | Pinned upstream includes `step_websocket.go` and `examples/hrp/websocket_test.json` (open, ping, read, write, write/read, close) | `verify-engine-integration.mjs` starts a local Gorilla WebSocket peer and runs a real testcase covering handshake/status+headers, ping/pong, write/read text, JSON read/extraction, variable reuse, and normal close; asserts 7 executed steps | Windows native-engine passed; macOS pending (job queued) |
| UIXT MCP service | Upstream `cmd/mcpserver.go`, `uixt/`, `docs/uixt/mcp-tools.md`, and `mcphost --with-uixt` | Linux run #51263091654 and native Windows/macOS jobs in #51263091643 passed XTDriver external MCP contract checks, configured external MCP host → Parser round trip, UIXT stdio initialize/tools/list and `list_available_devices` call; `mcphost --with-uixt --dump` exported 54 records including `uixt.tap` and the configured fixture tool on all three platforms | Linux, native Windows and native macOS real-engine passed for commit `2e84c0e1a76e10a94a0f2d333081e66c309d5e4f`; physical device actions not accepted |
| Configured external MCP server | Upstream `mcphost.MCPHost`, `Parser.CallMCPTool`, and `XTDriver.CallMCPTool` | On pinned HttpRunner commit `47996ed22fb19dd911e382002cceb898a2897f06`, `verify-mcp-host-parser-e2e.mjs` starts a real stdio fixture and verifies `MCPHost.NewMCPHost` → `GetTool` → `Parser.CallMCPTool`, including `initialize`, `tools/list`, and custom `tools/call`; the separate XTDriver contract fixture verifies forwarding and error/timeout/closed-client cases | Linux and Windows passed; macOS pending (job queued) |
| Physical Android/iOS UI operations | Upstream UIXT device and driver packages | Workbench device/session/policy/workflow modules exist; native MCP test intentionally does not invoke device actions | Not yet accepted on real devices |
| CLI conversion — missing output directory | Upstream `TCaseConverter.genOutputPath()` uses the supplied output directory; file creation fails when that directory is absent, and the Harness compatibility patch propagates the conversion error | Real pinned-engine fixture converts valid JSON to YAML with a nonexistent `--output-dir`; asserts non-zero command result, diagnostic, and no fallback output beside the source | Linux #51213902239 and native Windows #51213902049 passed; macOS not accepted |
| CLI conversion — Curl extension aliases | `FromTypeCurl.Extensions()` accepts both `.txt` and `.curl` | Real pinned-engine fixture converts `.curl` to JSON and executes the generated testcase; the existing `.txt` fixture covers YAML and JSON outputs | Linux #51213902239 and native Windows #51213902049 passed; macOS not accepted |
| CLI conversion — YAML extension aliases | `FromTypeYAML.Extensions()` accepts both `.yaml` and `.yml` | Real pinned-engine fixture converts `.yml` to JSON and executes the generated testcase | Linux #51213902239 and native Windows #51213902049 passed; macOS not accepted |
| CLI run — directory and multiple positional testcase paths | Upstream `cmd/run.go` delegates one or more positional paths to `HRPRunner.Run`; `LoadTestCases` recursively walks directory inputs, loads `.yml`, `.yaml`, and `.json`, skips hidden directories, and ignores non-testcase extensions | Real pinned-engine fixture passes a directory containing YAML and nested JSON plus a separate explicit JSON path; verifies all three requests execute in deterministic discovery/argument order, hidden-directory and `.txt` inputs are skipped, and the saved summary aggregates exactly 3 testcases and 3 steps | Linux real-engine passed in #51250142739 (commit `fb98e57cc3a8ca3c4eeef34bf9abf0f02f115bcb`); native Windows/macOS confirmation pending |
| CLI conversion — directory and multi-input batches | Upstream `hrp convert` accepts directory inputs and multiple explicit source paths; outputs are named from source basenames | Real pinned-engine fixtures cover valid + malformed inputs, empty/no-match directories, multiple explicit paths with basename collisions, replacement of existing outputs, directory symlink targets, dangling symlinks, and a mixed valid + dangling-symlink directory. The mixed case asserts that the earlier valid testcase output is retained and executable, while the later dangling symlink produces a readable diagnostic and aggregate command failure. | Linux, native Windows, and native macOS real-engine integration passed in #51225205379 / #51225205351 (commit `adc3d3483b719c68f9b2def71d11e28d972c9fc7`) |
| CLI conversion — defaults and conflicting format flags | Upstream `cmd/convert.go` initializes JSON as the default input/output and resolves YAML before Postman/HAR/Curl and before pytest/JSON respectively | Real pinned-engine fixture verifies JSON→JSON defaults and YAML precedence when both JSON/YAML source and target flags are enabled; generated YAML is executed | Linux #51213902239 and native Windows #51213902049 passed; macOS not accepted |
| CLI conversion — profile merge, override and invalid input | Upstream `cmd/convert.go` exposes `--profile` / `-p` to merge or replace request headers and cookies during conversion | Real pinned-engine fixtures verify default merge, `override: true`, `-p`/`-d` aliases, and now reject both malformed JSON and missing profile files with non-zero exit status and no partial testcase artifact | Positive merge/override fixtures committed earlier; new invalid-profile negative fixtures committed on `audit/cli-compatibility` and await CI; macOS confirmation pending |
| CLI conversion — Curl to YAML / pytest | Upstream `cmd/convert.go`, `convert/from_curl.go`, `convert/README.md` advertises Curl → JSON/YAML/Pytest | Native integration invokes pinned `hrp convert --from-curl --to-yaml` and executes generated testcase; additionally converts the same Curl capture to pytest, runs the generated Python testcase through managed `hrp pytest`, checks JUnit success and verifies the actual HTTP request reaches the local fixture | JSON/YAML historical Linux and native Windows evidence recorded above; new Curl → pytest real-engine fixture committed on `audit/cli-compatibility` and awaits CI; macOS confirmation pending |
| CLI conversion — HAR to YAML / pytest | Upstream `cmd/convert.go`, `convert/from_har.go`, patched `parser.go` | Native integration invokes pinned `hrp convert --from-har --to-yaml` and executes generated testcase; an additional HAR → pytest fixture converts to Python, runs it through managed `hrp pytest`, checks one passing JUnit testcase and verifies the actual HAR request reaches the local HTTP fixture | HAR JSON/YAML historical Linux and native Windows evidence recorded in prior runs; new HAR → pytest fixture committed on `audit/cli-compatibility` and awaits CI; macOS confirmation pending |
| CLI conversion — Postman Collection v2.0 / v2.1 | Upstream `convert/from_postman.go` documents both Postman Collection v2.0.0 and v2.1.0 schemas | v2.1 and v2.0 fixtures convert to JSON/YAML and execute both outputs; each schema version now also has a dedicated Postman → pytest fixture that runs the generated Python testcase through managed `hrp pytest`, checks JUnit success and verifies the actual HTTP request reaches the local fixture | Historical JSON/YAML evidence exists for v2.1 on Linux/Windows; v2.0 JSON/YAML and both versions’ pytest conversion fixtures are committed on `audit/cli-compatibility` and await CI; macOS evidence remains pending |
| CLI conversion — Apache ab | Pinned upstream `convert/README.md` conversion matrix marks Apache ab unsupported for JSON, YAML, GoTest and PyTest output | No conversion fixture is expected; this is an upstream capability boundary, not a Harness regression | Upstream unsupported |
| CLI conversion — Swagger / JMeter | Upstream `convert/from_swagger.go`, `convert/from_jmeter.go`, `convert/README.md` | Upstream Swagger source remains TODO and JMeter source is a stub; upstream README matrix marks both unsupported | Upstream unsupported |
| Report generation | Upstream `cmd/report.go`, report templates | Native `hrp report` is run against a real execution summary; verifies non-empty HTML output beside `hrp_summary.json`, then verifies an empty result folder fails without leaving a misleading report | Windows native-engine passed; macOS pending (job queued) |
| Pytest integration | Upstream `cmd/pytest.go` and `convert --to-pytest` | Managed/project Python invocation; YAML → pytest and JSON → pytest conversion; generated tests execute through `hrp pytest`; JUnit success/failure assertions, collection-only, options-first invocation, and pytest fixture setup/teardown are exercised. Third-party plugin fixtures verify `-p` loading and hook execution, collection-hook exceptions, missing plugin dependency import errors, managed timeout handling, and selection of project-specific Python environments with conflicting pinned `six` versions (`1.16.0` vs `1.15.0`), alternating project executions, and restoration of each project's dependency version. | Existing Linux and native Windows real-engine coverage passed in #51041116894 / #51041116923; plugin load/failure/dependency/timeout and project-environment selection fixtures are committed on `audit/cli-compatibility` and await CI; macOS native confirmation pending; broad third-party plugin ecosystem compatibility remains open |
| Go/Python plugins | Upstream `startproject --go`, `build debugtalk.go`, Go function-plugin RPC, Python `debugtalk.py` plugin and hook APIs | The real-engine fixture scaffolds a Go project, builds `debugtalk.bin` with `hrp build`, verifies generated `Sum` registration, and invokes `Sum(19, 23)` from a testcase; the Python fixture builds and executes a custom function using a dependency installed only in the isolated project environment, verifies setup/teardown ordering, dependency-generation switching, failed replacement recovery and cleanup. Engine execution now selects the Python generation from the acquired usage lease (single atomic selection); lease acquisition retries when cleanup wins the resolve-to-lease race, with a deterministic regression fixture; active child lease retention/release remains covered. | Go and Python plugin real-engine fixtures passed on Linux #51041116894 and native Windows #51041116923; new cleanup/lease race regression and lease-first selection changes are committed on `audit/cli-compatibility` and await CI; macOS confirmation pending; broader third-party Python plugin compatibility and plugin failure/timeout edge cases remain open |
| Android/iOS CLI utilities | Upstream `adb` and `ios` commands | Both are listed in command registry; no device-backed CLI acceptance evidence in current native integration | Not yet verified |
| MCP host (`mcphost`) | Upstream `cmd/mcphost.go`, `mcphost/dump.go`, and `mcphost/host.go` | Real `mcphost --dump` exports configured external MCP tools; real `mcphost --with-uixt --dump` exports both configured tools and built-in UIXT tools. Harness routes finite `--dump` invocations through its managed runtime while keeping interactive `mcphost` on the managed-service path | One-shot export passed on Linux #51263091654 and native Windows/macOS #51263091643 for commit `2e84c0e1a76e10a94a0f2d333081e66c309d5e4f`; interactive host remains not yet verified |
| HttpRunner server | Upstream `server` command | Managed-service lifecycle fixture in `verify-engine-integration.mjs`: start, `/ping` and `/` health checks, graceful stop, TCP port release, restart, second shutdown. The full Linux real-engine job #51041116894 passed with this fixture; native Windows/macOS confirmation is pending. | Linux real-engine passed; native confirmation pending |
| Shell completion / scaffold / docs | Upstream completion, startproject and wiki commands | Real-engine assertions generate Bash/Zsh/Fish/PowerShell completion output and verify shell-specific markers. Scaffold acceptance covers default Python project generation, generated `debugtalk.py` execution with an explicit isolated venv, existing-directory rejection without `--force`, destructive replacement with `--force` inside a disposable fixture, and the existing `--empty` project case. Upstream `hrp wiki` (aliases `info`, `docs`, `doc`) launches the system browser to open `https://httprunner.com`; it is not a documentation generator or publisher. Browser launch is intentionally not invoked in headless real-engine tests. | Shell completion generation passed on Linux, Windows and macOS in #51204297681. Expanded Python/conflict/force scaffold checks passed on Linux (#51213902239) and native Windows (#51213902049); native macOS scaffold confirmation remains pending. Wiki behavior confirmed by pinned upstream source inspection only; OS browser launch not executed in CI. |

## Confirmed test boundary

The native integration workflow runs the pinned source-built engine and the same real-engine protocol/conversion acceptance suite on the supported Windows and macOS targets. Linux is not a supported Harness runtime target; its platform-guard rejection is not counted as an HttpRunner protocol failure or as a supported-platform acceptance result. The native integration test verifies the upstream UIXT MCP protocol without requiring a connected phone or simulator. Therefore it proves process startup, MCP initialization, tool discovery, schema presence and shutdown—not that tapping, swiping, screenshots, app installation, browser automation or AI-assisted UI flows work on physical devices.

The latest successful native integration evidence is the Windows job in workflow #51041116923; it completed the full real-engine suite and uploaded its integration log. HTTP/2, WebSocket (seven protocol steps), Curl/HAR/Postman conversion, and report generation are accepted on Windows. The macOS job in that workflow remains queued, so no macOS native result is claimed. Linux is intentionally excluded from the supported-runtime target matrix.

## Remaining first-phase acceptance work

1. Conversion import-format coverage now includes Postman Collection v2.0 and v2.1, alongside Curl and HAR. The new v2.0 real-engine fixture is awaiting CI; review any further upstream-supported external import formats before closing this item.
2. Expand the command and option matrix for `hrp run`, `convert`, `report`, project scaffolding, shell completion and documented CLI utilities; current CLI surface smoke checks do not prove every flag/edge case.
3. Expand pytest integration beyond the current accepted CLI invocation, collection, fixture, JSON/YAML conversion, and JUnit success/failure fixtures; broader third-party pytest plugin compatibility remains open.
4. Go custom-function plugin build and execution now have real-engine coverage on Linux and Windows. Extend acceptance to plugin process failure/timeout behavior and broaden Python plugin compatibility beyond the current isolated dependency/custom-function fixture; macOS confirmation remains pending.
5. Keep physical Android/iOS operations and interactive `mcphost` explicitly marked partial. The HttpRunner server lifecycle fixture passes in the Linux and Windows real-engine workflows; macOS native confirmation remains an open platform gate.

RPC, load testing, and the later platform acceptance phase remain out of scope until the first-phase items are closed, in the user-approved order.

## Acceptance rule

Do not mark the full HttpRunner 5.0 compatibility goal complete until each upstream command family and protocol feature has a documented Harness entry point, a reproducible fixture, and passing real-engine evidence on the supported target platforms. This matrix is a living checklist, not a claim of complete compatibility.


## Acceptance update — 2026-12-19

- The real-engine workflow for Harness commit `1fef5159a4b2fee25f4b3924f46a9b2508f3841f` completed successfully on Linux (run [#50457782488](https://github.com/win-123/httprunner-harness/actions/runs/50457782488)).
- The native Windows/macOS integration workflow for the same commit was still in progress when this update was recorded (run [#50457782475](https://github.com/win-123/httprunner-harness/actions/runs/50457782475)); do not count it as passed until both jobs complete successfully.
- The real-engine suite now includes a managed HttpRunner server lifecycle fixture: startup, HTTP health/root endpoints, graceful stop, TCP port release, restart, and second shutdown. This is a fixture addition, not yet a cross-platform acceptance claim.
- The auto-popup CLI fixture now explicitly sets testcase `auto_popup_handler: false` and passes `--enable-auto-popup-handler`, checking that the global CLI setting overrides the testcase value. This proves configuration propagation/precedence only; actual popup recognition and closure on a real UI device remain unaccepted.
- External MCP configuration currently proves stdio process startup, initialize handshake, and connection. It does not yet prove custom external tool discovery and invocation through the complete HttpRunner parser/XTDriver path. Upstream `Parser.CallMCPTool` and `XTDriver.CallMCPTool` are distinct APIs; neither may be inferred from a successful handshake or the built-in UIXT `list_available_devices` call.


## Acceptance update — 2026-12-19 (commit c2ec876)

- Added `scripts/runtime/verify-uixt-mcp-contract.mjs` and wired it into Linux, Windows, and macOS HttpRunner integration workflows.
- The script temporarily adds a Go test to the pinned HttpRunner source checkout and verifies six `XTDriver.CallMCPTool` cases without a physical device: success/argument forwarding, missing server, transport error, MCP business error, context timeout, and closed-client behavior. The temporary source file is removed in a `finally` block.
- At the time of this update, the latest commit's CI was still running. Windows ARM64, Windows x64, and macOS ARM64 cross-build jobs had completed successfully; macOS x64 and native Windows/macOS real-engine integration were still running. The source validation test job had passed. Do not count the new Go contract test as passed until the native/Linux jobs complete.
- This contract fixture validates the XTDriver call boundary only. It does not close the configured external MCP process → MCPHost → parser → XTDriver end-to-end gap described above.


## Acceptance update — 2026-12-19 (commit 3f8d92e)

- Linux real-engine workflow [#50458897438](https://github.com/win-123/httprunner-harness/actions/runs/50458897438) completed successfully for commit `3f8d92e257fcf28bd3f99e406308847ad1b9751d`.
- Confirmed successful steps: pinned HttpRunner CLI build; XTDriver external MCP contract test; configured external MCP stdio process → MCPHost tool discovery → Parser.CallMCPTool round trip; and real HttpRunner CLI execution. The workflow log artifact upload also completed.
- The native Windows/macOS workflow [#50458897443](https://github.com/win-123/httprunner-harness/actions/runs/50458897443) remained in progress at this update. macOS CLI build completed and its XTDriver contract test was running; Windows dependency setup completed and CLI build was running. Neither native platform is counted as passing this new MCP acceptance yet.
- The four-platform HttpRunner runtime build verification [#50458897472](https://github.com/win-123/httprunner-harness/actions/runs/50458897472), CI [#50458897466](https://github.com/win-123/httprunner-harness/actions/runs/50458897466), runtime platform tests [#50458897432](https://github.com/win-123/httprunner-harness/actions/runs/50458897432), and desktop installer workflow [#50458897511](https://github.com/win-123/httprunner-harness/actions/runs/50458897511) completed successfully. Four runtime binaries and the signed development manifest were published by the development runtime workflow.
- This closes the Linux external MCP host/parser test gap, not the entire HttpRunner 5.0 compatibility goal. Physical-device UI operations, full pytest matrix, Go plugin acceptance, CLI option edge cases, and native Windows/macOS confirmation remain open.


## Acceptance update — 2026-12-22 (commit 4e40dbad)

- Linux real-engine workflow [#51041116894](https://github.com/win-123/httprunner-harness/actions/runs/51041116894) completed successfully. Every job step passed, including the full `verify-engine-integration.mjs` run, final pinned CLI version/help checks, and integration-log artifact upload.
- The full integration script includes the managed HttpRunner server lifecycle checks: start, health/root endpoints, stop, port release, restart, and second stop. Since the complete script step passed, these Linux assertions passed as part of the run.
- The native Windows/macOS workflow [#51041116923](https://github.com/win-123/httprunner-harness/actions/runs/51041116923) is not yet complete: Windows is executing the real-engine integration step; macOS remains queued. Do not mark either native target as accepted for this commit yet.
- This update records Linux real-engine evidence only. It does not close the full HttpRunner 5.0 compatibility goal; JSON/YAML conversion round trips, the expanded CLI option matrix, pytest, Go plugin coverage, and hardware-dependent UIXT actions remain open as applicable.


## Acceptance clarification — JSON interchange and pytest conversion (2026-12-22)

- The current real-engine integration script already covers native JSON → YAML → JSON round trips and executes the generated YAML and JSON artifacts.
- It also covers JSON → pytest conversion, executes the generated Python test through the managed `hrp pytest` command, and asserts JUnit success; separate YAML → pytest and deliberate assertion-failure fixtures verify failure propagation.
- These checks are included in the successful Linux real-engine run [#51041116894](https://github.com/win-123/httprunner-harness/actions/runs/51041116894). The Windows native job in [#51041116923](https://github.com/win-123/httprunner-harness/actions/runs/51041116923) has now completed successfully, including the real-engine integration and artifact upload. The macOS job in the same run remains queued, so macOS acceptance is still pending.


## Native Windows acceptance update — 2026-12-22

- In native workflow [#51041116923](https://github.com/win-123/httprunner-harness/actions/runs/51041116923), Windows job `157589351773` completed successfully. The native CLI build, XTDriver MCP contract, configured external MCP host/parser round trip, full real-engine integration, and integration-log artifact upload all passed.
- The macOS job `157589351094` remains queued and is not accepted yet. The successful Windows job does not imply macOS acceptance.


## Native Windows/macOS status correction — 2026-12-22

- Rechecked GitHub Actions run [#51041116923](https://github.com/win-123/httprunner-harness/actions/runs/51041116923): Windows job `157589351773` completed successfully; macOS job `157589351094` is still queued with no runner assigned.
- The full real-engine suite on Windows passed, including HTTP/2, WebSocket, Curl/HAR/Postman conversion, report generation, pytest conversion/execution, Server lifecycle and MCP integration fixtures.
- All matrix rows and the platform boundary above now report Windows as passed and macOS as pending. No macOS pass is inferred from the Windows result.


## Go plugin acceptance update — 2026-12-22

- The existing `verify-engine-integration.mjs` fixture already exercises the pinned upstream Go plugin lifecycle: `hrp startproject --go`, `hrp build debugtalk.go -o <project>`, generated `debugtalk_gen.go` registration, non-empty project-root `debugtalk.bin`, and a real testcase invoking `Sum(19, 23)` with the result observed by the local HTTP fixture.
- Because the full real-engine script passed in Linux workflow [#51041116894](https://github.com/win-123/httprunner-harness/actions/runs/51041116894) and native Windows job [#51041116923](https://github.com/win-123/httprunner-harness/actions/runs/51041116923), Go plugin build and invocation are accepted on those targets. The macOS job in #51041116923 remains queued; no macOS result is claimed.
- This closes the basic Go custom-function plugin build/invocation gap only. Plugin process failure/timeout behavior and broad third-party Python plugin compatibility still require dedicated acceptance.


## CLI run argument-forwarding acceptance — 2026-12-22

- Added a focused `HttpRunnerEngineService` unit test proving that `run` receives and forwards the supplied testcase path and upstream flags unchanged after the app-managed Python `--venv` prefix is applied. The fixture covers `--failfast`, `--log-requests-off`, `--http-stat`, `--log-plugin`, `--proxy-url` with its value, `--case-timeout` with its value, `--mcp-config` with its value, and `--gen-html-report`.
- This verifies argument preservation at the managed-engine boundary only. It does not claim each upstream flag's semantic effect has been independently exercised against the real engine; those require dedicated real-engine fixtures or existing feature-specific evidence.


### CLI argument validation correction

- The managed-engine argument-forwarding fixture uses the upstream-supported `--continue-on-failure` flag. An initial draft used `--failfast`, which is not part of the pinned HttpRunner v5 `run --help` surface; that draft was corrected before treating the fixture as acceptance evidence.
- The real-engine integration script already contains behavioral fixtures for `--gen-html-report`, `--proxy-url`, `--log-requests-off`, `--http-stat`, `--continue-on-failure` and `--case-timeout`. These assert generated reports, actual proxy hops, suppressed sensitive request output, latency statistics, subsequent-step execution after a failed validation, and timeout behavior respectively.


## Convert profile option acceptance — 2026-12-22

- Inspected the pinned upstream `cmd/convert.go` and `convert/main.go`: `--profile` loads a profile that adds or replaces request headers and cookies on every converted step. With `override: true`, the converter clears each step's existing header/cookie maps before applying the profile; without it, profile values are merged.
- Added native real-engine fixtures for both modes. Each fixture converts a JSON testcase to JSON using `--profile` and an explicit `--output-dir`, inspects the emitted artifact, then executes it against the local HTTP server and verifies actual headers/cookies on the wire.
- This adds behavioral coverage for `--profile` and confirms `--output-dir` in the same flow. It does not claim a passing result until the new real-engine workflow completes.


## Convert directory-input acceptance — 2026-12-22

- Added a pinned real-engine fixture that passes a directory (not individual file paths) to `hrp convert` with `--from-json` and an explicit `--output-dir`.
- The fixture verifies that both matching JSON files in the directory are converted, a nonmatching YAML file is skipped, a nested JSON file is not recursively converted, input files remain unchanged, and both generated JSON testcases execute successfully against the local HTTP fixture server.
- The tested behavior matches upstream `cmd/convert.go`: it reads the directory's immediate entries, then filters by the selected source format's extensions. It is intentionally non-recursive.
- CI result for the prior `--profile` acceptance commit `2af7f681`: Linux real-engine integration completed successfully. The new directory fixture is pending CI on this commit.

## Convert invalid-input and batch-error acceptance — 2026-12-22

- Inspected the pinned upstream cmd/convert.go: directory entries are processed in sorted order, nonmatching extensions are skipped, and conversion errors are logged while iteration continues. The Harness-pinned CLI compatibility patch adapts the command result so conversion failures are reported as a non-zero command result.
- Added real-engine fixtures for malformed JSON and YAML, empty input directories, directories with no matching source extensions, and mixed directories containing a valid testcase followed by malformed JSON.
- The expected batch contract is explicit: empty/no-match directories succeed without output; malformed single-file conversions fail without a generated testcase; a mixed directory keeps the successful earlier output, skips the invalid entry, and returns a failed command result.
- These are test assertions added to the integration suite; count them as accepted only after the matching real-engine workflow passes.

## Convert multi-input and output-collision acceptance — 2026-12-22

- Inspected the pinned upstream CLI: `hrp convert` accepts one or more positional paths and processes them in argument order; each directory contributes its immediate entries. The converter derives output filenames from the source basename plus `_test`, under `--output-dir` when supplied.
- The JSON output path is written through the upstream file-dump helper. Added real-engine tests to establish the observable collision contract rather than relying on filename assumptions: multiple explicit inputs with the same basename target one output, the later argument wins, and an already-existing output file is replaced.
- Both resulting artifacts are executed by the pinned engine after conversion. These cases remain pending acceptance until the current real-engine workflow passes.


## Convert missing-path and fixture-ordering correction — 2026-12-22

- The full pinned real-engine suite on Linux completed successfully for Harness commit `202cbd8c`, including the newly added Curl `.curl` alias and missing-`--output-dir` conversion fixtures.
- Native Windows executed the same suite but stopped during test-fixture setup: directory creation and a file write were scheduled concurrently, allowing the write to race ahead of its parent directory. This is a test-harness ordering defect, not an HttpRunner conversion failure. The affected directory and mixed-batch fixtures are being changed to await directory creation before writing their files.
- Added a focused missing-input-path fixture: a nonexistent `.json` path is passed explicitly with `--from-json --to-yaml`; the CLI must return failure, emit `convert case failed`, and leave no output file.
- Windows and macOS native acceptance for these latest conversion fixtures remains pending until the corrected workflow completes successfully.

## Shell completion and project scaffold acceptance — 2026-12-23

- Real-engine checks invoke `hrp completion bash`, `zsh`, `fish`, and `powershell` through the app-managed HttpRunner engine service. Each command must succeed, emit non-empty output, and include a shell-specific marker. This verifies generation only; it does not claim that a generated script was evaluated or installed into an interactive user shell.
- The completion-generation assertions passed on Linux, Windows, and macOS in real-engine workflow [#51204297681](https://github.com/win-123/httprunner-harness/actions/runs/51204297681).
- Expanded scaffold checks now exercise the default Python mode with an isolated explicit venv, verify generated project files and `debugtalk.py`, and execute a generated Python function through the real `hrp run` engine. They also verify that an existing directory is preserved without `--force`, and that `--force` removes prior contents only inside a disposable test project before recreating the scaffold.
- The expanded scaffold assertions passed as part of the complete real-engine integration script on Linux (run [#51213902239](https://github.com/win-123/httprunner-harness/actions/runs/51213902239)) and native Windows (run [#51213902049](https://github.com/win-123/httprunner-harness/actions/runs/51213902049)). The script's final `status: passed` is reached only after the scaffold file, generated Python plugin registration, real `sum(19, 23)` execution against the local HTTP fixture, directory-conflict protection, and isolated `--force` assertions complete. Native macOS remains queued in run #51213902049 and is not accepted yet.
- Pinned upstream inspection confirms `hrp wiki` and aliases `info`, `docs`, and `doc` call `wiki.OpenWiki()`, which launches `https://httprunner.com` using `open` (macOS), `xdg-open` (Linux), or `explorer` (Windows). This is a browser-launch shortcut, not documentation generation/publishing. The OS browser launch is deliberately excluded from headless real-engine automation; end-user desktop launch behavior still needs a manual smoke check.


## Native conversion batch acceptance update — 2026-12-23 (commit adc3d34)

- Linux real-engine workflow [#51225205379](https://github.com/win-123/httprunner-harness/actions/runs/51225205379) completed successfully. Its full pinned HttpRunner CLI integration step passed.
- Native Windows and macOS jobs in [#51225205351](https://github.com/win-123/httprunner-harness/actions/runs/51225205351) both completed successfully, including native CLI builds, XTDriver MCP contract checks, configured external MCP host/parser round trips, and the full real-engine integration step.
- The mixed directory fixture orders the valid testcase before the dangling symlink. It verifies that the valid output remains present and executable, while the subsequent dangling symlink yields a readable conversion diagnostic and a failed aggregate command result. This ordering reflects the upstream sorted directory-entry processing and avoids expecting output from a conversion that aborts at the first failing entry.
- This accepts the checked-in conversion batch and symlink fixtures on Linux, native Windows, and native macOS for this commit. It does not close the overall HttpRunner 5.0 compatibility goal or physical-device UI acceptance.


## CLI run plugin-logging acceptance — 2026-12-23 (commit adc3d34)

- The real-engine fixture creates a separate Python plugin project to avoid reusing a previously initialized plugin process/cache, enables `--log-plugin`, and invokes a custom Python function from a real testcase.
- It asserts the upstream plugin logger emits both `set plugin log level` and `level=debug`, and verifies the function's returned value reaches the local HTTP fixture. This checks the option's observable debug-logging behavior, not merely argument forwarding.
- The full real-engine integration script passed on Linux in [#51225205379](https://github.com/win-123/httprunner-harness/actions/runs/51225205379), native Windows and macOS in [#51225205351](https://github.com/win-123/httprunner-harness/actions/runs/51225205351). Therefore this specific `--log-plugin` fixture is accepted on all three tested environments for commit `adc3d3483b719c68f9b2def71d11e28d972c9fc7`.


## CLI run option behavioral acceptance — 2026-12-23

- The real-engine integration suite includes behavioral fixtures for `--gen-html-report` (report artifact creation), `--proxy-url` (a recorded forward-proxy hop), `--log-requests-off` (URL and sensitive payload markers absent from CLI output while the server receives the complete request), `--http-stat` (latency output while the request executes exactly once), `--continue-on-failure` (the next step executes after a validation failure), and `--case-timeout` (the in-flight step completes but the next step is not run).
- Additional fixtures exercise `--log-plugin` with a real Python custom function and assert DEBUG-level plugin logging, and `--enable-auto-popup-handler` overriding a testcase-level `false` setting. The latter accepts configuration propagation and precedence only; physical popup recognition/closure on Android/iOS devices remains unaccepted.
- The integration workflow also verifies configured external MCP server loading and MCPHost-to-Parser tool invocation, covering the `--mcp-config` integration path.
- These fixtures are part of the full real-engine integration script that passed on Linux in [#51225205379](https://github.com/win-123/httprunner-harness/actions/runs/51225205379), and on native Windows/macOS in [#51225205351](https://github.com/win-123/httprunner-harness/actions/runs/51225205351), for commit `adc3d3483b719c68f9b2def71d11e28d972c9fc7`. This accepts only the listed option behaviors, not every `hrp run` option or all HttpRunner 5.0 functionality.

## CLI run continue-on-failure short alias — 2026-12-23 (commit 0f811d4)

- Added a dedicated real-engine fixture invoking `hrp run -c` with a testcase whose first step fails validation and whose second step must still issue its HTTP request. The fixture asserts the expected failed testcase result while confirming both requests were observed; this verifies the short alias behavior rather than only flag forwarding.
- The full pinned real-engine suite passed on Linux in workflow [#51233431635](https://github.com/win-123/httprunner-harness/actions/runs/51233431635) and native Windows in workflow [#51233431716](https://github.com/win-123/httprunner-harness/actions/runs/51233431716). Both uploaded logs explicitly contain `continue-on-failure-short-alias.yaml` with `testcase-passed`.
- Native macOS remains queued in workflow #51233431716 and is not accepted for this fixture yet. This closes only the `-c` behavior check on Linux and Windows; it does not imply full `hrp run` option coverage or complete HttpRunner 5.0 compatibility.


## Native Windows/macOS real-engine acceptance update — 2026-12-23 (commit 7fbbb16)

- Native integration workflow [#51236870069](https://github.com/win-123/httprunner-harness/actions/runs/51236870069) completed successfully on both Windows job `158263585765` and macOS job `158263585121`. Both jobs completed the pinned HttpRunner CLI build, XTDriver external MCP contract checks, configured external MCP host/parser round trip, full real-engine integration step, and native log artifact upload.
- The Windows and macOS logs explicitly show successful execution of the Curl, HAR, Postman, YAML and JSON fixtures; YAML → pytest and JSON → pytest conversion and generated-test execution; pytest setup/teardown; JSON/YAML testcase execution; request/auth/form/multipart/download/extraction cases; parameterization; HTTP/2; WebSocket; Go custom-function plugin build/invocation; Python plugin hooks, debug logging, environment switching, failed replacement recovery and cleanup; and native Server/MCP integration checks. The integration script ended with `"status": "passed"` on both platforms.
- The same run verifies the `hrp run` short aliases added in commit `7fbbb16`: `-g` generates a valid HTML report, `-p` performs an observed forward-proxy hop, and `-s` writes `hrp_summary.json`. The HTML assertion was corrected in this commit; both native logs now finish successfully.
- Linux real-engine workflow [#51236870088](https://github.com/win-123/httprunner-harness/actions/runs/51236870088) also completed successfully for this commit. The ordinary CI workflow [#51236870026](https://github.com/win-123/httprunner-harness/actions/runs/51236870026) and four-platform runtime build workflow [#51236870064](https://github.com/win-123/httprunner-harness/actions/runs/51236870064) passed as well.
- Native Windows and macOS are now accepted for the checked-in real-engine suite at this commit. This is not a claim that every HttpRunner 5.0 command, flag, plugin, or physical-device UI operation has been accepted; the remaining first-phase gaps below still apply.


## CLI run directory and multi-path acceptance update — 2026-12-23 (commit fb98e57)

- Added a real pinned-engine fixture that invokes `hrp run` with a directory and an additional positional JSON testcase path in one command.
- The directory contains a YAML testcase, a nested JSON testcase, a hidden-directory testcase, and a non-testcase text file. The fixture verifies recursive JSON/YAML discovery, skips the hidden directory and non-testcase extension, executes the separately supplied path, and checks the exact request order.
- The saved execution summary must aggregate exactly three testcases and three steps, with all passing.
- Linux real-engine workflow [#51250142739](https://github.com/win-123/httprunner-harness/actions/runs/51250142739) completed successfully. Its log explicitly records `run-directory-and-multiple-paths-passed` with `testcases: 3` and `teststeps: 3`; the integration script ended with `"status": "passed"` and uploaded its log artifact.
- Native Windows/macOS acceptance for this newly added fixture has not yet run. This accepts the directory/multiple-path behavior on Linux only, not across all supported native platforms or all `hrp run` options.


## MCP host and UIXT export acceptance update — 2026-12-23 (commit 2e84c0e)

- Fixed the managed engine's one-shot routing so `mcphost --dump` is accepted as a finite command while interactive `mcphost` remains a managed-service operation. Added a unit test asserting argument forwarding, working directory, stdout capture and exit status; ordinary CI workflow [#51263091747](https://github.com/win-123/httprunner-harness/actions/runs/51263091747) passed.
- Linux real-engine workflow [#51263091654](https://github.com/win-123/httprunner-harness/actions/runs/51263091654) and native Windows job in [#51263091643](https://github.com/win-123/httprunner-harness/actions/runs/51263091643) both completed successfully. Their logs explicitly record `mcphost-tools-export-passed` (one configured fixture tool) and `mcphost-with-uixt-tools-export-passed` (54 exported records, including `uixt.tap` and the configured fixture tool).
- The same runs passed the XTDriver MCP contract, configured external MCP host → MCPHost → Parser round trip, and the complete checked-in real-engine integration script.
- Native macOS job in #51263091643 was cancelled before completion. No macOS result is claimed for this commit. These checks validate UIXT tool discovery/export without a physical device; they do not accept real Android/iOS tap, swipe, screenshot or app-control behavior. Interactive `mcphost` lifecycle remains unverified.


## Native macOS MCP host/UIXT export acceptance update — 2026-12-23

- Re-ran the cancelled macOS job `158349641052` in native workflow [#51263091643](https://github.com/win-123/httprunner-harness/actions/runs/51263091643). The rerun completed successfully, including native HttpRunner CLI build, XTDriver MCP contract, configured external MCP host/parser round trip, full real-engine integration, and log upload.
- The macOS log explicitly records `mcphost-tools-export-passed` with one configured fixture tool and `mcphost-with-uixt-tools-export-passed` with 54 exported records, including `uixt.tap` and the configured fixture tool; the full integration script ends with `status: passed`.
- Together with Linux run #51263091654 and native Windows job #158387742256 in #51263091643, one-shot `mcphost --dump` and `mcphost --with-uixt --dump` export acceptance is now passed on Linux, Windows and macOS for Harness commit `2e84c0e1a76e10a94a0f2d333081e66c309d5e4f`.
- This does not verify physical Android/iOS device operations or the interactive `mcphost` session lifecycle; both remain separate acceptance items.


## Interactive mcphost terminal compatibility audit — 2026-12-23

- Inspected pinned upstream `cmd/mcphost.go` and `mcphost/chat.go`: without `--dump`, the command creates a model-backed chat session (`MCPHost.NewChat`) and enters `Chat.Start`, which renders a terminal form using `huh.NewForm(...).Run()`; model configuration is resolved before the prompt loop starts.
- Harness `HttpRunnerManagedService` currently launches managed processes with piped stdin/stdout/stderr and exposes bounded stdin writes. Existing tests validate process lifecycle, stream handling, restart/stop behavior and input forwarding with controlled child-process fixtures; they do not prove a real TTY-backed chat session.
- Therefore interactive `mcphost` is **not yet accepted** as a working desktop chat experience. A PTY/terminal-session bridge and model-provider configuration/credential path need explicit design and real-process acceptance before this row can be upgraded. One-shot `--dump` support is separately accepted above.


## CLI wiki command scope correction — 2026-12-23

- Inspected pinned upstream `cmd/wiki.go` and `internal/wiki/{main,open_darwin,open_linux,open_windows}.go`. `hrp wiki` plus aliases `info`, `docs`, and `doc` open `https://httprunner.com` through the platform browser launcher (`open`, `xdg-open`, or `explorer`). They do not generate or publish local documentation.
- The matrix now records this precise behavior and avoids claiming a documentation-generation gap. Automated invocation is intentionally omitted because it launches an external browser; a desktop smoke test remains the appropriate acceptance for this side effect.


## Android/iOS device-independent CLI help acceptance — 2026-12-23 (commit cd35004)

- Added seven real-engine help-surface checks that do not require a connected device: `hrp adb --help`, `hrp adb install --help`, `hrp adb screencap --help`, `hrp ios --help`, `hrp ios apps --help`, `hrp ios mount --help`, and `hrp ios xctest --help`.
- Each case invokes the pinned HttpRunner 5.0 CLI through the Harness-managed engine and asserts successful exit status plus expected command descriptions, subcommands, flags, and enum values.
- Linux real-engine workflow [#51284111732](https://github.com/win-123/httprunner-harness/actions/runs/51284111732) passed. Its job log contains `mobile-cli-help-passed` with `cases: 7`, followed by the integration summary `status: passed`.
- Native macOS job in [#51284111720](https://github.com/win-123/httprunner-harness/actions/runs/51284111720) also passed the full real-engine integration. Its log contains the same seven-case pass marker and final `status: passed`.
- Native Windows job in [#51284111720](https://github.com/win-123/httprunner-harness/actions/runs/51284111720) passed the full real-engine integration. Its log contains `mobile-cli-help-passed` with `cases: 7`, followed by the integration summary `status: passed`.
- This accepts only the listed device-independent CLI help surfaces on the platforms marked passed. It does not verify physical Android/iOS device operations, all mobile CLI commands, or complete HttpRunner 5.0 compatibility.


## Expanded Android/iOS device-independent CLI help coverage — 2026-12-23

- The initial seven-case mobile CLI help suite passed on Linux, Windows, and macOS in the real-engine workflow for commit `cd35004844dc2d916a61720047d4d80509debd1d`. The Windows job log in [#51284111720](https://github.com/win-123/httprunner-harness/actions/runs/51284111720) confirms `mobile-cli-help-passed` with `cases: 7` and final `status: passed`.
- Expanded the suite in commit `d8f1de77b1a533aedb30ea706116de14006aa8ca` to 14 cases by adding device-independent help checks for `hrp adb devices` and iOS `devices`, `install`, `ps`, `reboot`, `tunnel`, and `uninstall`.
- Linux real-engine workflow [#51286105440](https://github.com/win-123/httprunner-harness/actions/runs/51286105440) passed and its job log records `mobile-cli-help-passed` with `cases: 14`.
- Native Windows job in [#51286105516](https://github.com/win-123/httprunner-harness/actions/runs/51286105516) passed and its job log records `mobile-cli-help-passed` with `cases: 14`.
- Native macOS job in [#51286105516](https://github.com/win-123/httprunner-harness/actions/runs/51286105516) remains queued; macOS acceptance is pending and must not be marked passed until its log records `cases: 14`.
- These are parser/help-surface checks only; no device commands are invoked. They do not verify physical Android/iOS device operations, all mobile CLI behavior, or complete HttpRunner 5.0 compatibility.


## CLI `hrp run` option-level acceptance matrix — 2026-12-28 audit

Pinned upstream source: `cmd/run.go`, `runner.go`, `step.go`, and `internal/httpstat/main.go` at `47996ed22fb19dd911e382002cceb898a2897f06`. This table distinguishes upstream flag registration from the behavior exercised by the Harness real-engine suite. Historical successful workflow evidence applies only to the fixtures included in those runs; the latest audit-branch additions remain pending CI.

| Upstream option | Upstream behavior / wiring | Harness real-engine fixture | Current assessment |
|---|---|---|---|
| Positional testcase paths | One or more files/directories passed to `HRPRunner.Run` | Recursive directory + nested YAML/JSON + explicit extra path; deterministic request order, hidden directory and non-testcase filtering, aggregate summary | Real-engine fixture exists; earlier Linux evidence recorded above; current audit-branch revision not rerun |
| `--continue-on-failure` / `-c` | Sets failfast to false | First step fails validation, second request still executes, final process exit is non-zero | Behavioral fixture exists; historical real-engine evidence; latest audit revision pending CI |
| Default fail-fast | Default `continue-on-failure=false` | First failed validation prevents the following request; non-zero exit | Behavioral fixture exists; historical real-engine evidence |
| `--log-requests-off` | Does not call `SetRequestsLogOn`; suppresses request/response detail logs | Unique URL and payload/header markers are absent from process output while fixture server confirms the full requests arrive | Behavioral fixture exists; latest additional header-preservation assertion is in audit commit `bc7deee`; no CI for that audit commit |
| `--http-stat` | Calls `SetHTTPStatOn`; upstream `StepResult.HttpStat` serializes as `httpstat` in each step record; duration map has ten named millisecond fields | Requires human-readable latency output and checks the first saved step record contains all ten non-negative integer fields with positive `Total` | Strengthened fixture in audit commit `fe6f16a`; CI evidence pending |
| `--log-plugin` | Enables plugin debug logging | Executes a real Python plugin function and asserts debug-level plugin log output | Behavioral fixture exists; historical real-engine evidence; latest audit revision pending CI |
| `--proxy-url` / `-p` | Configures the runner's HTTP proxy | Local forward proxy observes the absolute target URL and forwards the uniquely marked request to the HTTP fixture; long and short forms checked | Behavioral fixture exists; historical real-engine evidence |
| `--save-tests` / `-s` | Controls persistence of `hrp_summary.json` | Without flag, request succeeds and no summary is written; with `-s`, request succeeds and summary is written | Behavioral fixture exists; historical real-engine evidence |
| `--gen-html-report` / `-g` | Calls `GenHTMLReport`, which also enables summary persistence | Both long and short forms execute the request and create a non-empty HTML report during `hrp run` | Behavioral fixture exists; historical real-engine evidence |
| `--case-timeout` | Float seconds; CLI initializes a one-shot timer on the shared `HRPRunner`; a non-zero testcase `case_timeout` calls `SetCaseTimeout` again during testcase initialization | Existing single-testcase boundary fixture plus new two-testcase leakage fixture and CLI-vs-testcase precedence fixture | **Upstream limitation / not per-testcase isolated:** the timer is shared and is not reset automatically for each testcase. The new two-testcase fixture proves that when the first testcase's only in-flight step outlasts the CLI timer, the second testcase immediately times out before its first step. The precedence fixture proves testcase `case_timeout: 5` replaces CLI `--case-timeout 0.5`. Latest audit-branch fixtures are not yet CI-verified |
| `--mcp-config` | Sets the configured MCP host path on the runner | Valid stdio fixture receives MCP `initialize` and allows the API testcase to run; missing config file and malformed JSON both return non-zero, emit initialization diagnostics, and prevent testcase HTTP requests | Valid startup/handshake plus missing-path and malformed-JSON failures are covered by fixtures; tool-call behavior is covered separately by MCP host/parser integration, not proven by this option fixture; new negative fixture CI pending |
| `--enable-auto-popup-handler` | Enables the global auto-popup handler on the runner | API testcase with testcase-level setting false checks global setting propagation/precedence and successful API execution | Configuration propagation only; popup detection/closure on a physical UI device is not accepted |
| `--failfast` | Not registered by pinned upstream `cmd/run.go` | No valid CLI option fixture | Not a supported `hrp run` flag; use default fail-fast or `--continue-on-failure` |

### Audit conclusions

- All ten flags registered by pinned upstream `cmd/run.go` are now mapped to a concrete Harness fixture or an explicit partial-acceptance boundary.
- The table does **not** claim every behavior has passed in the latest branch. The latest `--http-stat` summary assertions and the latest request-log marker assertion have no associated CI run on `audit/cli-compatibility`.
- The upstream `httpstat` structure is not inferred from console text: `step.go` defines `StepResult.HttpStat map[string]int64` with JSON key `httpstat`, and `internal/httpstat/main.go` defines the duration keys. This is the contract asserted by audit commit `fe6f16a92442783d01ef57e6c1cce12df162c94d`.
- The app-managed engine's Python `--venv` prefix is Harness runtime plumbing, not an upstream `hrp run` option. The forwarding unit test validates that app-managed prefix plus user arguments are preserved; it is not counted as an upstream CLI flag.

- Workbench's testcase runner now exposes the complete pinned upstream `hrp run` flag set in its advanced options: request-log suppression, plugin logging, HTTP proxy, case timeout, MCP config, and auto-popup handler, in addition to the existing report/summary/continue/stat controls. The server validates proxy scheme, timeout bounds, and project-relative JSON MCP config paths before constructing argv.
- Failed-run retry reconstructs all enabled run flags and their values, so retrying a testcase does not silently drop proxy, timeout, MCP, logging, or popup-handler settings.
- A focused Workbench option/validation/retry test file was added. It is committed but has not been executed in this environment; it is not yet acceptance evidence.
- Next real-engine gaps should focus on negative/edge semantics and cross-platform evidence, not re-testing flag registration or repeatedly rebuilding desktop installers.


## Multi-testcase `--case-timeout` behavior audit — 2026-12-28

- Added a real pinned-engine two-testcase fixture. The first testcase contains one slow request and no following step, so the 1.5-second CLI timer expires while the request is in flight but is not consumed by that testcase. The second testcase then reads the expired timer before its first step; the fixture uses a 1.5-second CLI limit and requires exit code 39, two testcase summaries, exactly one executed step, and no second-testcase HTTP request.
- Added a precedence fixture with testcase-level `case_timeout: 5` and CLI `--case-timeout 0.5`. The first request takes about 2.5 seconds and the second request must still execute, proving the testcase config resets/replaces the CLI timer during `NewCaseRunner`.
- The pinned upstream source confirms the cause: `HRPRunner.Run` iterates testcase runners sequentially using one shared runner; `SetCaseTimeout` creates a one-shot timer; `SessionRunner.Start` checks its channel only before each step; and `NewCaseRunner` applies a non-zero testcase `CaseTimeout` by calling `SetCaseTimeout` again.
- These new fixtures are committed to `audit/cli-compatibility` but have not run in CI. They are behavioral acceptance tests awaiting execution, not evidence of a passing run. The source-level behavior is confirmed; the upstream shared-timer limitation remains and should not be represented as independent per-testcase timeout support.


## Postman Collection v2.0 import acceptance fixture — 2026-12-28

- Added a distinct Postman Collection v2.0.0 schema fixture instead of relying only on the existing v2.1.0 collection.
- The fixture invokes the pinned `hrp convert --from-postman --to-json`, executes the generated HttpRunner testcase against the local HTTP server, and asserts method, query parameter, custom header, content type and JSON body.
- This expands the checked-in fixture matrix but is not yet CI-verified; prior v2.1 Linux/Windows evidence does not establish v2.0 acceptance or macOS acceptance.



## HAR preview freshness and selection UI contract — 2026-12-28

- Fixed a stale-preview state edge case in the Workbench converter: changing the HAR input path now clears the old request inventory and selected indices, hides the stale list, and disables conversion until the new file is previewed.
- A failed preview now also clears the previous selection and disables conversion, rather than leaving a previously enabled action visible.
- Added a browser Workbench contract test covering the preview controls, URL/method/type filters, bulk selection actions, SHA-256 + explicit selected-index submission, mandatory selection at the server route, and stale-preview invalidation.
- This is a source-contract regression test. It does not replace a browser-driven interaction test or a live `/api/har/preview` → `/api/convert` route integration test. The new test is committed but has not been executed in this environment.

## HAR selected-request native conversion fixture — 2026-12-28

- Extended `verify-engine-integration.mjs` to construct a HAR containing an unrelated leading request, apply the same `selectHarEntries` helper used by Workbench with an explicit selected index, and write the resulting filtered archive.
- The fixture passes that filtered archive to the pinned native `hrp convert --from-har --to-yaml`, executes the generated testcase against the local HTTP fixture, and asserts that exactly the selected request reaches the server with its method, query, custom header, content type, and JSON body intact.
- This adds a real-engine acceptance fixture for the selection-helper → native-converter boundary. It does not yet exercise the live Workbench HTTP preview/convert routes or the browser UI.
- The fixture is committed on `audit/cli-compatibility`; no workflow run is associated with the commit yet. Treat it as implemented, not passed.


## HAR HTTP route integration boundary — 2026-12-28

- Extracted the two HAR endpoints into `apps/workbench/src/har-http-routes.mjs`; the Workbench server now delegates `POST /api/har/preview` and the HAR branch of `POST /api/convert` to this handler. Workspace containment, regular-file/20 MiB checks, SHA-256 freshness, explicit non-empty selection, temporary filtered HAR creation, native `hrp convert` argument construction, and cleanup ownership remain in the request path.
- Added `apps/workbench/src/har-http-routes.test.mjs`, which starts a real local HTTP server around the extracted handler and sends HTTP requests. The cases assert preview inventory/digest, selected-entry-only temporary HAR contents passed to the conversion launcher, missing/empty selection rejection, stale digest conflict, traversal rejection, wrong extension rejection, and malformed HAR rejection.
- This closes the extracted route-handler HTTP boundary, but it is **not** a full process-level test of the complete `server.mjs` listener, browser-driven UI, or the bundled native HttpRunner engine. The new tests have not been executed in this environment; no pass is claimed. Native `hrp convert` remains covered separately by the checked-in engine integration fixture, which also awaits CI for the current audit branch.


### HAR route extraction follow-up — 2026-12-28

- Corrected the extracted handler after source review: restored the missing path-validation condition delimiter, initialized the conversion source path for non-HAR formats, and kept HAR temp-file ownership transfer to the queued run. Non-HAR inputs now resolve to a workspace-relative path derived from the validated real path.
- Expanded the HTTP route tests with a non-HAR JSON-to-YAML argument regression case and a scheduler-failure case that verifies a prepared temporary HAR is removed when the run cannot be queued.
- Updated the browser/workbench source-contract test to follow the extracted handler rather than asserting that the removed route implementation remains inline in `server.mjs`. It now checks server delegation, the preview endpoint, explicit-selection enforcement, and preview digest/selected-index forwarding.
- These changes address source-level integration regressions found during review. They have **not been executed** in this environment. The previous route test suite therefore remains unverified; do not interpret source inspection or GitHub commits as a passing test run.


### HAR route boundary hardening — 2026-12-28

- HAR preview now checks the byte count again after reading the file, in addition to the earlier file-stat check, so a file that grows between stat and read cannot bypass the 20 MiB cap.
- Extended the HTTP route fixture with negative cases for duplicate, non-integer, negative, and out-of-range selected request indices; missing HAR files; and an oversized HAR file created as a sparse fixture.
- The route tests now contain seven HTTP-level cases in total. They remain test source only: this environment did not execute Node, so no runtime pass is claimed. The complete Workbench server listener and the native HttpRunner engine are still not process-level accepted.

### HAR scheduler rejection consistency — 2026-12-28

- Source review found that `startCommand` inserted a run into the in-memory/history snapshot before calling `runScheduler.enqueue`. If the scheduler was already closed, enqueue threw synchronously, leaving an orphaned queued run even though the HAR route removed its temporary archive.
- Reordered run registration and history persistence to occur only after the scheduler accepts the task. A rejected task is therefore not added to the run map or persisted as queued.
- The HAR route now preserves an integer `error.statusCode` from the scheduler, so `RUN_SCHEDULER_CLOSED` is returned as HTTP 503 instead of being flattened to HTTP 400.
- Updated the HTTP-level failure fixture to assert HTTP 503, the scheduler error code, and temporary HAR cleanup.
- These changes are committed but not executed here. They are not a runtime pass; full Workbench process and native `hrp convert` acceptance remain pending.

### Run scheduler shutdown and cancellation lifecycle — 2026-12-28

- Reviewed the Workbench shutdown path: queued runs returned by `runScheduler.close()` are marked cancelled and passed through `finishRun()`; active runs receive an abort signal and shutdown waits for their completion. User-initiated queued cancellation also passes through `finishRun()`.
- Added `apps/workbench/src/run-scheduler.test.mjs` for closed-scheduler rejection (including HTTP 503 metadata), shutdown of active + queued runs, and queued cancellation before execution.
- Executed the three scheduler lifecycle cases with Node.js 22.16.0 against a local copy of the exact scheduler module source retrieved from this branch: **3 passed, 0 failed**. The test file itself is committed, but the full repository test command and Workbench process-level HAR route test have not been run; do not interpret this isolated scheduler test as full HAR acceptance.

### Scheduler drain/shutdown race regression — 2026-12-28

- Added a fourth scheduler test for the narrow race where `enqueue()` is immediately followed by `close()`, before the scheduler's `queueMicrotask` drain starts. The queued run is returned by shutdown, its abort signal is set, and its execute callback must never run.
- Executed four scheduler lifecycle scenarios with Node.js 22.16.0 using the scheduler module source copied from the current branch: **4 passed, 0 failed**. The local network still cannot resolve GitHub, so the full repository checkout, full test suite, complete Workbench process test, and bundled-engine HAR conversion were not run.
- The server shutdown implementation already routes queued shutdown cancellations through `finishRun()`, which unlinks run-owned temporary paths; user-initiated queued cancellation uses the same finish path. This is supported by source review, not yet by an end-to-end process test.

### HAR preview-to-conversion source mutation regression — 2026-12-28

- Added an HTTP-level regression that previews a HAR file, rewrites that same path with different request content, then submits the original preview SHA and selection.
- Expected contract: conversion returns HTTP 409 with `HAR_SOURCE_CHANGED`; the stale selection must not be applied to the modified archive.
- Source review confirms the Workbench main HTTP dispatcher delegates both HAR endpoints to the shared handler and the conversion handler passes the selected temporary archive to the existing `convert` command through `startCommand`.
- This new regression is committed but not executed in a full repository checkout. No workflow run is available for this branch; native `hrp convert` and complete Workbench process acceptance remain pending.


### HAR preview response freshness — 2026-12-28

- Source review found an asynchronous UI race: the user could change the HAR input path while the preview request was in flight; the response for the old path could then repopulate the request list and re-enable the conversion button.
- The preview handler now compares the current input path with the path captured when the request started before accepting the response. A mismatch is rejected and the existing failure path clears the inventory and disables conversion.
- The server-side preview SHA-256 check remains the authoritative protection against the file contents changing after preview. This UI guard addresses a separate stale-path response race.
- The change is committed in `dbc5c1f9005d77a49229357d656e0edb92de21c3`. Browser-driven interaction coverage and full Workbench tests have not been executed in this environment; this is a source-level fix, not runtime acceptance.


### HAR preview context freshness — 2026-12-28

- Extended the stale-response guard: a preview response is accepted only if both the HAR input path is unchanged and the current input format is still `har`.
- Switching formats while preview is in flight now rejects the response; the existing failure path clears the inventory/selection and keeps conversion disabled.
- Added `apps/workbench/test/har-workbench-contract.test.mjs` to assert that path/format freshness is checked before inventory acceptance and that rejected previews clear state.
- Changes: `7057cc4ba7cd8552a57809b6c6d9c0ed1f311790`, `67e6c72bfe8812d44115e9eaa205ca3d6fe0c620`.
- The new test has not been executed in a complete repository checkout. This is source-contract coverage only; browser interaction and real-engine acceptance remain pending.


### HAR stale-preview fallback preserves other conversion formats — 2026-12-28

- A further race was identified: when a HAR preview was in flight and the user switched the input format to JSON/YAML/Postman/cURL, the stale HAR response was correctly rejected, but the shared error handler unconditionally disabled the Convert button.
- The error handler now disables conversion only when the currently selected input format is still HAR. Non-HAR conversion remains available after a rejected or failed HAR preview.
- Updated `apps/workbench/test/har-workbench-contract.test.mjs` to assert the format-aware disabled state.
- Changes: `7267564d227465c38668e5f1d8fca3f7d92f7b3c`, `2a508ec069bdeb3110b8f5c98178edcedf1bf603`.
- Source review only; the new contract test has not been executed in a full checkout.
- The existing `httprunner-native-integration.yml` workflow supports manual `workflow_dispatch` and includes `apps/workbench/test/**` in its push path filters. The linked GitHub integration does not expose a workflow-dispatch action, so this run must be started from GitHub Actions UI on branch `audit/cli-compatibility`; no workflow file or packaging trigger was changed.


### HAR regression tests wired into the native integration workflow — 2026-12-28

- Source review found that `httprunner-native-integration.yml` had path filters covering Workbench tests but did not actually execute the HAR route, workspace-file, or UI contract tests. The workflow's real-engine script alone does not exercise the HAR conversion endpoint.
- Added a focused Node test step after dependency installation to execute:
  - `apps/workbench/src/har-http-routes.test.mjs`
  - `apps/workbench/test/workspace-files.test.mjs`
  - `apps/workbench/test/har-workbench-contract.test.mjs`
- No workflow trigger, branch filter, desktop build, or packaging step was changed.
- Commit: `4dfd9ba5d5fbecd57263af5418a17502c19c629f`.
- The workflow has not been dispatched; this commit wires the tests into the manual native integration run but does not constitute a test result.


### HAR inventory rejects unsupported URL schemes — 2026-12-28

- Source review found that the HAR inventory treated any URL accepted by the JavaScript `URL` parser as a valid selectable request, including `ftp:` and `file:` URLs. Those are not HTTP requests and could make an otherwise valid selected batch fail during native HttpRunner conversion.
- HAR inventory now marks non-HTTP/HTTPS URLs invalid and displays an explicit explanation; valid HTTP/HTTPS entries remain selectable.
- Added inventory fixtures for FTP and file URLs in `apps/workbench/test/workspace-files.test.mjs`.
- Commits: `738891ef8b846f74ddd441ed4c68c1c15eab1e53`, `f69f9795fea9d27a9617bc09e94eb5e4e07ddb94`.
- Static source review only; the tests have not yet been executed in a full checkout.


### HAR selection enforces HTTP(S) at the server boundary — 2026-12-28

- The request inventory already marked FTP and file URLs invalid, but source review found that the server-side `selectHarEntries()` helper only checked the request object shape. A direct API caller could still submit those indices and bypass the UI's protocol restriction.
- Selection now parses each chosen URL and independently enforces `http:` or `https:`; malformed URLs and unsupported schemes are rejected before a filtered HAR is written or passed to native `hrp convert`.
- Added regression coverage for valid HTTPS, FTP, file, and malformed URL selections.
- Source changes and tests are committed, but the full HAR/workspace test suite has not been executed on this audit branch. This is not runtime acceptance evidence.


### HAR selection preserves full request payload — 2026-12-28

- Added a focused selection-helper regression fixture with Authorization, Cookie headers and cookie records, repeated same-name headers, repeated/encoded query parameters, multipart form parameters and body text, response metadata, and HAR page/archive metadata.
- The fixture asserts the selected entry's nested request/response structures are retained unchanged and that duplicate header entries are not collapsed during selection.
- This validates the HAR inventory-selection/filtering boundary only. It does not prove that pinned native `hrp convert` preserves every authentication or multipart detail in its generated testcase or on the wire; that requires the real-engine fixture to be extended and executed.
- The new test is committed but has not been run in a complete checkout or CI on this branch.


### Native HAR conversion wire-fidelity fixture expanded — 2026-12-28

- Extended `scripts/runtime/verify-engine-integration.mjs` with a second HAR fixture that runs through the pinned native `hrp convert --from-har --to-yaml` path and executes the generated testcase against the local HTTP capture server.
- The fixture checks the actual wire request for Authorization, Cookie, duplicate same-name headers and their order, repeated query parameters (including an encoded slash), HTTP method, and exact JSON body bytes-as-text.
- This is an executable acceptance test definition, not a passing result: the native integration script has not been run in a complete checkout for this change. Native converter behavior for these fields remains unverified until that run succeeds.


### Native HAR multipart limitation confirmed from pinned upstream source — 2026-12-28

- The runtime build workflow pins upstream HttpRunner source commit `47996ed22fb19dd911e382002cceb898a2897f06`.
- Inspection of that exact upstream revision's `convert/from_har.go` shows `makeRequestBody()` only handles JSON, URL-encoded form, and plain text. Other MIME types, including `multipart/form-data`, enter a `TODO` branch and do not populate an upload body. Source: [pinned upstream implementation, `makeRequestBody()`](https://github.com/httprunner/httprunner/blob/47996ed22fb19dd911e382002cceb898a2897f06/convert/from_har.go#L505-L536).
- Updated the native integration fixture to record this as a known upstream limitation: native conversion should still emit the POST testcase, but the captured request currently has no multipart content type, boundary, filename, or file content. This is a negative compatibility guard, not a passing multipart feature.
- HAR selection still preserves multipart params verbatim. End-to-end multipart import is not accepted as supported by the current native converter.
- A future harness-side compatibility adapter may be considered without forking or rewriting `hrp convert`; it would need to materialize HAR file content safely and augment the generated testcase. Browser HAR exports that omit file bytes cannot be reconstructed and must be reported as incomplete.
- Commits: `aa65371d12bc9b1942528ca13fa74fc6019e9cf9`, `845a5738188357aefe81773f11a0c7dcc13953f6`, `e0159124a1f285a3b5e6a2a1d05117c7d6af556a`.


### HAR multipart adapter feasibility and safety contract — 2026-12-28

- Verified the pinned HttpRunner request schema: `request.upload` is supported by the runtime, and the native multipart encoder accepts text fields plus file-path expressions carrying MIME type and filename metadata.
- This confirms a Harness-side post-conversion adapter is technically feasible without replacing `hrp convert`; it does not change the current native HAR converter limitation.
- Added [the adapter implementation contract](har-multipart-adapter-contract.md), including deterministic HAR-to-generated-step matching, generated boundary ownership, asset cleanup lifecycle, repeated-field handling, and fail-closed diagnostics.
- Important data limitation: HAR file parameters expose an optional string `value` but no per-file encoding metadata in the pinned upstream struct. A filename is not file content; arbitrary binary fidelity cannot be assumed. Missing content must require user reselection and must never become an empty placeholder upload.
- Status: design/source verification only. Adapter implementation and real-engine multipart wire acceptance remain outstanding.
- Upstream references: [request upload schema](https://github.com/httprunner/httprunner/blob/47996ed22fb19dd911e382002cceb898a2897f06/step_request.go#L42-L58), [multipart encoder](https://github.com/httprunner/httprunner/blob/47996ed22fb19dd911e382002cceb898a2897f06/internal/builtin/function.go#L158-L222).


### Harness HAR multipart compatibility adapter implemented — 2026-12-28

- Added `apps/workbench/src/har-multipart-adapter.mjs`: after native `hrp convert` succeeds, it matches selected HAR entries to generated HttpRunner steps in source order and augments only multipart requests with the native `request.upload` field.
- The adapter materializes non-empty UTF-8 textual file values into per-run private temporary assets, preserves ordinary text fields, removes stale multipart Content-Type/Content-Length headers, and leaves boundary generation to HttpRunner.
- It fails closed for absent file bytes, unverified binary encodings, duplicate field names, unsafe filename tokens, and unsupported upload-expression values. It never reads a HAR-provided local path or fabricates an empty file.
- Workbench scheduling now runs the post-conversion adapter before marking the conversion complete and removes asset directories through the run cleanup lifecycle.
- Added unit tests at `apps/workbench/src/har-multipart-adapter.test.mjs`; added a real-engine integration fixture that first proves the native upstream limitation, then applies the adapter and asserts multipart boundary, field name, filename, and captured file content on the local HTTP wire.
- Added the unit test to the existing manual native integration workflow. No workflow triggers, desktop packaging, or build workflows were changed.
- Status: implementation and test definitions committed; **tests not yet executed** on this branch. Real-engine multipart wire acceptance remains pending. Binary upload and missing HAR file bytes remain unsupported.

- Added a HAR route-level lifecycle fixture proving that the selected archive is passed to native conversion, the post-conversion callback augments the generated YAML, and temporary asset paths are registered for cleanup.
- The native `request.upload` field is a map and cannot guarantee original multipart part ordering. Repeated field names and unsafe field tokens are rejected; order-sensitive multipart APIs remain outside the current support boundary.

- Follow-up parser audit against pinned `internal/builtin/function.go`: the native multipart encoder splits upload expressions on `;`, parses `=` as options, interprets a leading `@` as a local file path, and strips surrounding quotes. Harness now rejects text field values containing these ambiguous forms and has regression cases for `;`, `=`, leading `@`, and boundary quotes rather than silently corrupting the request.

- Added JSON-format parity coverage: a unit test verifies that JSON testcase output receives the same upload mapping and preserves unrelated headers, and the native integration fixture now exercises the adapted JSON testcase through the pinned HttpRunner engine and local multipart wire capture. These tests are authored but have not yet run in CI/runtime.

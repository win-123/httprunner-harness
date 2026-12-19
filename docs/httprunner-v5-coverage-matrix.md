# HttpRunner 5.0 compatibility coverage matrix

## Baseline

- Upstream repository: `httprunner/httprunner`
- Version: `v5.0.0-250818`
- Pinned source commit: `47996ed22fb19dd911e382002cceb898a2897f06`
- Harness branch at audit: `feature/r2-embedded-mcp`
- Audit baseline commit: `5727c70ec09a397bc6f3043780eb961c8a568070`

This matrix separates upstream capability, Harness wiring, and evidence from a real pinned HttpRunner process. A command appearing in the CLI registry is not proof that every option or workflow has passed acceptance.

## Status definitions

- **Real-engine passed**: the checked-in integration workflow executes the pinned native `hrp` binary and asserts the behavior.
- **Connected / partial acceptance**: Harness has a concrete integration path and some automated checks, but full behavior or real device execution is not accepted.
- **Not yet verified**: upstream contains the capability, but this repository's real-engine suite does not currently exercise it.
- **Fixture implemented; CI evidence pending**: a deterministic real-engine acceptance fixture is checked in, but its latest successful workflow result has not yet been confirmed.
- **Not exposed as one-shot**: the command is deliberately routed through a managed-service lifecycle or is not in the one-shot allowlist.

## Capability matrix

| HttpRunner capability | Upstream evidence | Harness integration / current evidence | Status |
|---|---|---|---|
| CLI runtime and version health | `cmd/cli`, `hrp -v` | Signed manifest install and real `hrp -v` check in native integration | Real-engine passed |
| API testcase execution | `run`, JSON/YAML testcase formats | Real JSON/YAML runs, request serialization, assertions, extraction, local HTTP server | Real-engine passed for listed fixtures |
| HTTP request features | Request model and HTTP runner | Query, headers, cookies, JSON, URL-encoded form, multipart upload, download, response metadata | Real-engine passed for listed fixtures |
| HTTP/2 protocol | `Request.HTTP2`, dedicated `http2.Transport`, TLS ALPN negotiation | Deterministic local TLS server built from the pinned upstream Go module; real `http2: true` testcase asserts negotiated protocol, method, query, header and JSON body | Windows native-engine acceptance passed; macOS re-run pending |
| Authentication | HTTP request auth/header support | Bearer and Basic Authorization interpolation fixtures | Real-engine passed for listed fixtures |
| Variables and environments | Config, testcase and parameter engine | YAML/JSON variables, .env precedence, extraction, workflow variable injection | Real-engine passed for listed fixtures |
| Parameterization | Parameters iterator | Cartesian product, iteration limit, variable precedence, unique and mixed unique/random fixtures | Real-engine passed for listed fixtures |
| Hooks and custom functions | Plugin / hook support | Isolated project Python environment, custom Python function, setup/teardown ordering | Real-engine passed for listed fixtures |
| Workflow orchestration | Harness workflow runner around upstream runs | Multi-step login/token reuse, cancellation, timeout and temporary-overlay cleanup | Connected; listed workflow fixtures passed |
| WebSocket protocol | Pinned upstream includes `step_websocket.go` and `examples/hrp/websocket_test.json` (open, ping, read, write, write/read, close) | `verify-engine-integration.mjs` starts a local Gorilla WebSocket peer and runs a real testcase covering handshake/status+headers, ping/pong, write/read text, JSON read/extraction, variable reuse, and normal close; asserts 7 executed steps | Windows native-engine acceptance passed; macOS/Linux pending |
| UIXT MCP service | Upstream `cmd/mcpserver.go`, `uixt/`, and `docs/uixt/mcp-tools.md` | Managed stdio MCP initialize, tools/list schema checks (including `tap_xy`), and managed shutdown | Connected / partial acceptance |
| Physical Android/iOS UI operations | Upstream UIXT device and driver packages | Workbench device/session/policy/workflow modules exist; native MCP test intentionally does not invoke device actions | Not yet accepted on real devices |
| CLI conversion — Curl to YAML | Upstream `cmd/convert.go`, `convert/from_curl.go`, patched `parser.go` | Native integration invokes pinned `hrp convert --from-curl --to-yaml` and executes generated testcase; parser compatibility patch now converts interface-backed YAML map keys through their underlying values; strict assertions require both URL-encoded fields | Windows native-engine acceptance passed; macOS/Linux pending |
| CLI conversion — HAR to YAML | Upstream `cmd/convert.go`, `convert/from_har.go`, patched `parser.go` | Native integration invokes pinned `hrp convert --from-har --to-yaml` and executes generated testcase; parser compatibility patch now converts interface-backed YAML map keys through their underlying values; strict assertions require the original JSON object | Windows native-engine acceptance passed; macOS/Linux pending |
| CLI conversion — Postman to YAML | Upstream `cmd/convert.go`, `convert/from_postman.go` (Postman Collection v2.1 model) | Native integration invokes pinned `hrp convert --from-postman --to-yaml`, then executes generated YAML and checks method, query, custom header and JSON body against the local HTTP fixture | Windows native-engine acceptance passed; macOS/Linux pending |
| CLI conversion — Swagger / JMeter | Upstream `convert/from_swagger.go`, `convert/from_jmeter.go`, `convert/README.md` | Upstream Swagger source remains TODO and JMeter source is a stub; upstream README matrix marks both unsupported | Upstream unsupported |
| Report generation | Upstream `cmd/report.go`, report templates | Native `hrp report` is run against a real execution summary; verifies non-empty HTML output beside `hrp_summary.json`, then verifies an empty result folder fails without leaving a misleading report | Windows native-engine acceptance passed; macOS/Linux pending |
| Pytest integration | Upstream `cmd/pytest.go` | `pytest` is in one-shot allowlist and uses managed/project Python; no broad pytest plugin matrix in current real-engine suite | Connected; partial acceptance |
| Go/Python plugins | Upstream plugin APIs and scaffold templates | Python plugin is exercised with isolated project dependencies; patcher contains pinned funplugin compatibility patches | Python path partially accepted; Go plugin not yet verified |
| Android/iOS CLI utilities | Upstream `adb` and `ios` commands | Both are listed in command registry; no device-backed CLI acceptance evidence in current native integration | Not yet verified |
| MCP host (`mcphost`) | Upstream `cmd/mcphost.go` | Command is classified as managed-service, not one-shot; interactive host compatibility not covered by current real-engine suite | Not yet verified |
| HttpRunner server | Upstream `server` command | Classified as managed-service; no end-to-end server lifecycle fixture identified in current real-engine suite | Not yet verified |
| Shell completion / scaffold / docs | Upstream completion, startproject and wiki commands | Commands are in one-shot allowlist; not included in current native integration assertions | Not yet verified |

## Confirmed test boundary

The native integration workflow runs the pinned source-built engine and the same real-engine protocol/conversion acceptance suite on the supported Windows and macOS targets. Linux is not a supported Harness runtime target; its platform-guard rejection is not counted as an HttpRunner protocol failure or as a supported-platform acceptance result. The native integration test verifies the upstream UIXT MCP protocol without requiring a connected phone or simulator. Therefore it proves process startup, MCP initialization, tool discovery, schema presence and shutdown—not that tapping, swiping, screenshots, app installation, browser automation or AI-assisted UI flows work on physical devices.

WebSocket acceptance code is now present in the pinned-engine integration fixture. It uses a deterministic local Gorilla WebSocket peer rather than the public echo endpoint, and asserts seven executed steps spanning handshake, ping/pong, text and JSON messages, extraction/reuse, and close. The remaining gate is to observe a successful run of the workflow containing this fixture on the supported native targets; until that evidence is recorded, do not label WebSocket as fully accepted.

## Next acceptance order

1. Confirm the new HTTP/2 fixture plus existing WebSocket, Curl and HAR fixtures pass on Linux, Windows and macOS; fix any engine or cross-platform fixture issues found.
2. Confirm the Postman v2.1 conversion fixture passes on Linux, Windows and macOS; keep Swagger/JMeter classified according to actual upstream support.
3. Add report-generation acceptance from a known summary, then validate generated files and report inventory/preview boundaries.
4. Add managed-service lifecycle acceptance for `server` and `mcphost`; do not route long-running services through the one-shot command executor.
5. Add device-backed UIXT acceptance on explicitly provisioned Android/iOS runners. Until then, report device operations as connected but not hardware-accepted.
6. Expand Go plugin, pytest, adb/ios and shell/scaffold command coverage.

## Acceptance rule

Do not mark the full HttpRunner 5.0 compatibility goal complete until each upstream command family and protocol feature has a documented Harness entry point, a reproducible fixture, and passing real-engine evidence on the supported target platforms. This matrix is a living checklist, not a claim of complete compatibility.

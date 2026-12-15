# HttpRunner compatibility acceptance plan

This plan is the release gate for claims that HttpRunner Harness is compatible with the pinned upstream HttpRunner CLI. A UI control, adapter stub, successful compile, or MCP tool listing is not evidence that an upstream capability works end to end.

## Status vocabulary

- **IMPLEMENTED**: code path exists; not a compatibility pass.
- **CI VERIFIED**: automated test passed in a named workflow on a named commit.
- **MANUAL VERIFIED**: completed on a real target machine/device with retained evidence.
- **BLOCKED**: a documented dependency prevents execution.
- **NOT VERIFIED**: no sufficient evidence yet.

Every result must record the upstream HttpRunner commit/version, Harness commit, OS/architecture, test fixture, command or UI steps, exit status, report artifact, and sanitized logs. A capability is production-accepted only when its required CI and manual evidence are both present.

## Compatibility matrix

| Area | Required behavior / acceptance scenario | Evidence required | Current status |
|---|---|---|---|
| Upstream version contract | Pin and display exact HttpRunner version/commit; detect unsupported or mismatched runtime | Runtime version probe and manifest integration test on each supported OS | CI VERIFIED on Linux, macOS and Windows for pinned `v5.0.0-250818` / source `47996ed22fb19dd911e382002cceb898a2897f06`; runtime mismatch UX NOT VERIFIED |
| CLI parity | Preserve upstream CLI commands, flags, exit codes, working-directory behavior and CI usage | Golden command matrix against pinned upstream binary; compare stdout/stderr and exit status | NOT VERIFIED |
| Testcase formats | Import, validate, edit, save, export YAML and JSON; preserve unknown fields and comments where promised | Round-trip fixtures including anchors, aliases, nested steps, custom fields and malformed input | NOT VERIFIED |
| API request execution | HTTP/HTTPS methods, URL, query, headers, cookies, body, auth, multipart and file upload | Local mock-server end-to-end tests for each request shape and failure path | PARTIAL CI VERIFIED on Linux, macOS and Windows: POST/JSON, query, headers, cookies, bearer/basic auth, form-urlencoded, multipart upload and download; full method/body/error matrix NOT VERIFIED |
| Protocol coverage | HTTP/2, WebSocket, RPC and any protocol exposed by the pinned release | Protocol-specific integration fixtures; do not infer support from generic HTTP tests | NOT VERIFIED |
| Variables and environments | Environment selection, variable precedence, secrets, environment files and runtime overrides | Precedence tests, secret-redaction tests, cross-run isolation | CI VERIFIED on Linux, macOS and Windows for JSON/YAML variable injection, project `.env` loading and precedence; secret-redaction and cross-run isolation NOT VERIFIED |
| Extraction and correlation | Extract response values, pass variables between steps and referenced testcases | Multi-step local API workflow with positive and missing-variable cases | CI VERIFIED on Linux, macOS and Windows for two-step extraction and URL variable reuse; broader reference parity NOT VERIFIED |
| Assertions | Status, headers, body, JSONPath/expressions and supported custom assertions | Passing and deliberately failing assertion fixtures; correct non-zero exit and report detail | CI VERIFIED on Linux, macOS and Windows for HTTP 404 response validation and negative fixture summary; full assertion catalog NOT VERIFIED |
| Hooks and functions | Setup/teardown, setup hooks, teardown hooks, custom functions and plugin loading | Hook ordering, failure propagation, cleanup-on-failure and plugin fixture tests | CI VERIFIED on Linux, macOS and Windows for Python custom-function evaluation and observable setup/teardown ordering; broader plugin discovery and failure propagation NOT VERIFIED |
| Parameterization | CSV/JSON/YAML datasets, Cartesian or supported parameter expansion, iteration reporting | Deterministic dataset fixtures and exact expected iteration count/results | CI VERIFIED on Linux, macOS and Windows for Cartesian expansion, sequential iteration limit and expected four iterations; CSV/JSON/YAML format parity NOT VERIFIED |
| Testcase reuse and layering | Referenced testcase, step reuse, project conventions and dependency resolution | Multi-file project fixture with relative paths and nested references | NOT VERIFIED |
| Browser automation | Browser launch, supported browser selection, actions, waits, screenshots and artifacts | Real browser integration on supported OS images; record optional dependency versions | NOT VERIFIED |
| Mobile automation | Android/iOS/Harmony capabilities exposed by pinned runtime and installed tools | Physical-device tests, OS/tool versions, permissions, one safe action and recovery tests | BLOCKED pending device/tooling evidence |
| Performance testing | Load profile, concurrency, duration, metrics, thresholds and report output | Controlled load run against disposable local service; compare upstream CLI metrics | NOT VERIFIED |
| Reports and artifacts | Preserve native HTML/JSON/log outputs, attachments, screenshots and report links | Artifact inventory, content/hash checks and sensitive-data redaction tests | IMPLEMENTED foundations; end-to-end parity NOT VERIFIED |
| MCP lifecycle | initialize, tools/list, dynamic schema discovery, invocation, cancellation, shutdown and reconnect | Protocol integration tests against actual upstream MCP process on Windows/macOS | CI VERIFIED on Linux, macOS and Windows for real upstream MCP initialize, tools/list and managed shutdown; invocation/cancellation/reconnect NOT VERIFIED |
| Error and process lifecycle | Timeout, cancellation, crash, stale process, non-zero exit and partial output | Fault-injection tests on each supported OS | PARTIALLY IMPLEMENTED; matrix NOT VERIFIED |
| Concurrency and isolation | Parallel runs do not share mutable variables, output paths or history state | Concurrent multi-run stress test and artifact integrity checks | NOT VERIFIED |
| Security | No shell interpolation; safe paths; redaction; bounded output; runtime signature/hash verification | Security tests, malformed-input tests, manifest tamper tests and threat review | PARTIALLY IMPLEMENTED; production review NOT VERIFIED |
| Desktop packaging | Install, launch, upgrade, uninstall and data retention on Windows x64/ARM64 and macOS universal | Real-machine manual acceptance with installer SHA-256 and logs | CI VERIFIED for Windows x64/ARM64 and macOS universal package generation and signed runtime manifest/hash verification; physical installation, launch, upgrade and uninstall NOT VERIFIED |
| Web workbench | Localhost binding, browser access, session lifecycle and documented deployment boundaries | Browser smoke test and deployment security review | IMPLEMENTED foundations; production deployment NOT VERIFIED |
| Extensibility | Upstream plugin/custom-function discovery and compatibility with documented extension API | Install and execute representative third-party/custom extension fixtures | NOT VERIFIED |

## Platform acceptance matrix

| Target | Automated build/integration | Real installation and smoke test | Current release decision |
|---|---|---|---|
| Windows x64 | Required | Required | Development preview only until evidence is attached |
| Windows ARM64 | Required on native build/runtime path | Required on native ARM64 device | Development preview only until evidence is attached |
| macOS Apple Silicon | Universal package and arm64 runtime required | Required on Apple Silicon Mac | Development preview only until evidence is attached |
| macOS Intel | Universal package and x64 runtime required | Required on Intel Mac | Development preview only until evidence is attached |
| Windows x86 (32-bit) | Not in current target matrix | Not applicable | Unsupported; do not advertise compatibility |

## Latest verified evidence

- Latest Harness branch commit at this update: `acf43faab129f5794b9cfeb2ff952290738cc50f`.
- Pinned upstream: HttpRunner `v5.0.0-250818`, source commit `47996ed22fb19dd911e382002cceb898a2897f06`.
- Real-engine integration on the report-tail implementation commit `2901fc2f6a76d816c654b9025fffd94e4519e68d`:
  - Linux real-engine run `49436096660`: success.
  - macOS native-engine job `152173470093`: success.
  - Windows native-engine job `152173470937`: success.
  - All three platforms emitted `status: passed` and passed the fixture set, including real two-step extraction and URL reuse, response-header extraction, response-cookie persistence, reading workflow values from `hrp_summary.json`, and injecting a login token into the next YAML testcase.
- Report-tail regression: the workflow runner now retains a bounded 64 KiB tail from stdout and stderr in addition to the initial 1 MiB capture, so a final HttpRunner summary notice is still discoverable after verbose output. Main CI run `49436290366` on commit `acf43faab129f5794b9cfeb2ff952290738cc50f` passed all 608 tests (608 passed, 0 failed), including the regression test for a summary notice emitted after more than 1 MiB of output.
- Runtime platform tests run `49436290280`: Windows runtime tests and Windows/macOS workspace-file tests passed; macOS runtime tests and macOS history-lock tests were still queued at the time of this update. Do not mark the complete runtime matrix green until those jobs finish.
- Desktop installer validation run `49436290310`: source validation and signing-configuration checks passed; packaging was skipped because production signing configuration is not supplied.
- Desktop development build run `49436290711`: runtime builds for Windows x64/ARM64 and macOS x64/ARM64 succeeded; Windows x64 and ARM64 development installers were packaged. The macOS Universal packaging job was still queued at the time of this update. The release workflow published Windows assets, but a macOS DMG/ZIP was not yet present in the release asset list.
- Development builds are not production releases. Physical installation, launch, upgrade and uninstall are not yet verified.
- Windows x86 (32-bit) is unsupported; current Windows targets are x64 and ARM64. macOS target is Universal (Intel x64 + Apple Silicon ARM64).
- Remaining unverified areas include HTTP/2, WebSocket, RPC, browser automation, mobile devices, load testing, full CLI parity, full assertion catalog, extension/plugin discovery, production signing/notarization and manual installation lifecycle tests.

## Execution plan and exit gates

### Phase 1 — Unblock repeatable delivery
- [x] Resolve the serial task queue startup/cancellation race with explicit scheduler-state synchronization and regression coverage (commits `8bf7b6d`, `a1e8cdc`, `416905c`, and subsequent queue lifecycle tests). Keep the cross-platform Runtime platform tests green on the release commit.
- [ ] Require CI and desktop development build validation to pass on the same commit.
- [ ] Build macOS universal DMG and ZIP; verify both files, architectures, runtime manifest signature and runtime hashes.
- [ ] Attach the exact installer SHA-256 values and release URL.
- Exit gate: CI green and release contains verified macOS DMG/ZIP. This proves packaging, not end-user installation.

### Phase 2 — API automation parity
- [ ] Build a local mock API fixture suite covering requests, variables, extraction, assertions, hooks, parameterization, references and environments.
- [ ] Execute each fixture through the upstream CLI and Harness UI/adapter; compare status, exit code and report data.
- [ ] Verify YAML/JSON import-export round trips and unknown-field preservation.
- Exit gate: all mandatory API fixtures pass on Windows x64 and macOS arm64; Intel macOS and Windows ARM64 are also required before claiming full desktop parity.

### Phase 3 — Protocols, browser and performance
- [ ] Add protocol-specific fixtures for every protocol supported by the pinned upstream version.
- [ ] Add browser automation smoke suites on supported browser/OS combinations.
- [ ] Add a controlled performance run and compare metrics with upstream CLI.
- Exit gate: report supported/unsupported capabilities precisely; no feature is marked compatible based only on a menu or command being present.

### Phase 4 — Mobile and extension compatibility
- [ ] Validate Android, iOS and Harmony separately where supported by upstream runtime and available host tooling.
- [ ] Execute representative custom function and plugin fixtures.
- [ ] Record device models, OS versions, toolchain versions, permissions and sanitized logs.
- Exit gate: hardware-dependent features remain BLOCKED until tested on actual devices; plugin compatibility requires at least one real extension fixture.

### Phase 5 — Production hardening
- [ ] Configure a stable production Ed25519 trust anchor and protected signing secret; test key rotation.
- [ ] Configure Windows code signing and macOS Developer ID signing/notarization.
- [ ] Complete install/upgrade/uninstall, offline runtime, tampered download, crash recovery and concurrency tests.
- [ ] Complete security review, privacy/log-redaction review, backup/restore and release rollback procedure.
- Exit gate: every mandatory platform row has CI and manual evidence, all release blockers are closed, and the supported feature matrix is published.

## Immediate next engineering tasks

1. Complete Runtime platform tests and desktop development builds on the same release commit; investigate any cross-platform failures before proceeding.
2. Verify the resulting macOS universal DMG/ZIP and Windows x64/ARM64 development installers, including artifact hashes and architecture metadata; production installers remain blocked until signing configuration is supplied.
3. Add API parity fixtures for the highest-value workflow: request -> extract -> variable reuse -> assertion -> report.
4. Investigate Windows x86 (32-bit) feasibility as a separate compatibility decision; do not add an Electron ia32 target until the Node/Electron/runtime dependency chain is proven buildable and testable.

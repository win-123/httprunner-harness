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
| Parameterization | CSV/JSON/YAML datasets, Cartesian or supported parameter expansion, step-level parameterization, Loop ordering, random/unique strategies and iteration reporting | Deterministic dataset fixtures and exact expected request sequence, iteration count, result/report consistency on each target OS | PARTIAL CI VERIFIED: Linux real-engine run `50194056886` passed testcase-level Cartesian expansion (4 iterations), CSV `parameterize()` (2 rows), JSON inline arrays, step-level parameter injection and step-level `loops: 2` ordering; the fixture verifies captured HTTP request order and values. Windows native real-engine job passed on Harness commit `497e33aeac35d93351042d78d9c40acba49a41ca`; macOS native job was queued when recorded. Random strategy fixture has been added in Harness commit `12caf0cd27ab72f43d39bd49cab074741077a3f4` but is not yet executed. Unique strategy NOT VERIFIED: pinned upstream `parameters.go` declares `pickOrderUnique`/`WithUniqueOrder`, but `newParametersIterator` special-cases only `random`; `unique` falls into sequential Cartesian expansion and wraps to the beginning when `Limit` exceeds the dataset. This is not a distinct no-duplicate sampling implementation; Harness must not advertise unique selection as supported without a reviewed upstream patch and regression tests. |
| Testcase reuse and layering | Referenced testcase, step reuse, project conventions and dependency resolution | Multi-file project fixture with relative paths and nested references | NOT VERIFIED |
| Browser automation | Browser launch, supported browser selection, actions, waits, screenshots and artifacts | Real browser integration on supported OS images; record optional dependency versions | NOT VERIFIED |
| Mobile automation | Android/iOS/Harmony capabilities exposed by pinned runtime and installed tools | Physical-device tests, OS/tool versions, permissions, one safe action and recovery tests | BLOCKED pending device/tooling evidence |
| Performance testing | Load profile, concurrency, duration, metrics, thresholds and report output | Controlled load run against disposable local service; compare upstream CLI metrics | NOT VERIFIED |
| Reports and artifacts | Preserve native HTML/JSON/log outputs, attachments, screenshots and report links | Artifact inventory, content/hash checks and sensitive-data redaction tests | IMPLEMENTED foundations; end-to-end parity NOT VERIFIED |
| MCP lifecycle | initialize, tools/list, dynamic schema discovery, invocation, cancellation, shutdown and reconnect | Protocol integration tests against actual upstream MCP process on Windows/macOS | CI VERIFIED on Linux, macOS and Windows for real upstream MCP initialize, tools/list and managed shutdown; invocation/cancellation/reconnect NOT VERIFIED |
| Error and process lifecycle | Timeout, cancellation, crash, stale process, non-zero exit and partial output | Fault-injection tests on each supported OS | PARTIALLY IMPLEMENTED; matrix NOT VERIFIED |
| Concurrency and isolation | Parallel runs do not share mutable variables, output paths or history state | Concurrent multi-run stress test and artifact integrity checks | PARTIAL IMPLEMENTATION: same-process, same-workspace HttpRunner executions are serialized; cross-process and multi-instance isolation NOT VERIFIED |
| Security | No shell interpolation; safe paths; redaction; bounded output; runtime signature/hash verification | Security tests, malformed-input tests, manifest tamper tests and threat review | PARTIALLY IMPLEMENTED; production review NOT VERIFIED |
| Desktop packaging | Install, launch, upgrade, uninstall and data retention on Windows x64/ARM64 and macOS universal | Real-machine manual acceptance with installer SHA-256 and logs | CI VERIFIED for Windows x64/ARM64 and macOS universal package generation and signed runtime manifest/hash verification; physical installation, launch, upgrade and uninstall NOT VERIFIED |
| Web workbench | Localhost binding, browser access, session lifecycle and documented deployment boundaries | Browser smoke test and deployment security review | IMPLEMENTED foundations; production deployment NOT VERIFIED |
| Extensibility | Upstream plugin/custom-function discovery and compatibility with documented extension API | Install and execute representative third-party/custom extension fixtures | NOT VERIFIED |

## Parameterization acceptance update — 2026-12-18

This update supersedes the earlier R2 entries below that described unique selection as NOT VERIFIED or awaiting execution.

- Harness commit `0a504bd3316c33f4f23751c42c2954c73739965e` fixes the unique-iteration limit clamp by inserting it before the final `return iterator` in the pinned `newParametersIterator` function. The previous implementation could place the clamp after the empty-input early return, leaving non-empty runs uncapped.
- The real-engine fixture `parameterized-unique.yaml` requests five unique values with `limit: 12`; Linux, Windows and macOS logs all report `testcase-passed` with five captured requests. Native Windows and macOS engine integration jobs and the Linux real-engine workflow completed successfully in workflow run [50206303338](https://github.com/win-123/httprunner-harness/actions/runs/50206303338) and [50206303367](https://github.com/win-123/httprunner-harness/actions/runs/50206303367). Source CI, runtime platform tests and four-platform runtime build verification for the same Harness commit also completed successfully in run [50206303366](https://github.com/win-123/httprunner-harness/actions/runs/50206303366), [50206303449](https://github.com/win-123/httprunner-harness/actions/runs/50206303449) and [50206303360](https://github.com/win-123/httprunner-harness/actions/runs/50206303360).
- Acceptance scope is limited to all-sequential/unique datasets and the five-value over-limit regression. Mixed random plus unique dimensions, distribution guarantees, and complete parameterization/report parity remain NOT VERIFIED. This does not establish full HttpRunner 5.0 compatibility.
- Desktop development installer jobs in run [50206303358](https://github.com/win-123/httprunner-harness/actions/runs/50206303358) are still packaging at the time of this update. Successful runtime builds and published ephemeral runtime artifacts are not installer artifacts; do not claim new Windows or macOS installers are available until installer verification and upload complete. Production installer signing remains separately blocked.

## Parameterization findings — R2 (2026-12-18)

- Harness commit `cfe91c0fd94644a3cb91070946496d2144ce1769` corrected the fixture model: independent sequential parameter arrays are expanded as a Cartesian product by the pinned upstream engine. Related values that must stay paired now use one composite parameter dataset.
- Harness commit `5b6e0ea8fa7284764826e978e74bcac8c9b6cdb9` added a real-engine step-level parameterization plus `loops: 2` request-order fixture. This run was superseded/cancelled after the next test correction; it is not acceptance evidence.
- Harness commit `497e33aeac35d93351042d78d9c40acba49a41ca` corrected an invalid assertion that expected step-name interpolation. The pinned engine preserves the literal step name and appends a parameter label; the same fixture verifies request path/header substitution instead. Linux real-engine integration passed in run `50194056886`, including step-level parameters and `loops: 2`; Windows native integration passed in run `50194056961` (Windows job). macOS native integration was still queued when this entry was recorded.

- Harness commit `0d0dfceb85334a9752b8e5a26e0edac5723966a4` corrected an over-escaped regular expression in the random-parameter request-path assertion. The prior failure was a JavaScript regex parse error before the engine fixture could run; it was not evidence of an HttpRunner random-selection defect. Replacement validation was triggered in Linux run `50194879908` and native Windows/macOS run `50194879775`; at the time of this update all three engine jobs were still in progress, so random behavior remains NOT VERIFIED.
- The installer workflow for commit `0d0dfceb85334a9752b8e5a26e0edac5723966a4` completed source validation successfully, but its production package matrix was skipped because `HTTPRUNNER_RUNTIME_MANIFEST_PUBLIC_KEY` is not configured. This is not an installer artifact or release. Four-platform build verification run `50194879730` was still running; it must not be treated as an installer build.
- Harness commit `8521b6be5a8759694f006400e0bdad89d83f47fa` adds a guarded source compatibility patch for `parameters.go`: when the overall or an individual strategy is `unique`, it shuffles the sequential Cartesian dataset once (without replacement) and caps a requested limit to the number of available combinations. Harness unit coverage was added in `e489da844aa508343664a1a9cd12e8c4f0ee2b23` and updated with the source fixture in `28016c86815a61c96c1a27d0d73f6f38fddba6cd`; a real-engine fixture covering five unique values with `limit: 12` was added in `4ccb1e26aa250eb9ce017624f8867b8839eeeba6`. This implementation is awaiting CI and real-engine verification on Linux, Windows and macOS. Mixed unique and random dimensions are not yet accepted as globally unique; acceptance currently targets all-sequential/unique datasets.
- The pinned upstream `parameters.go` declares `pickOrderUnique` and exposes `WithUniqueOrder()`, but the iterator implementation special-cases only `pickOrderRandom`; all other strategies are grouped into sequential Cartesian expansion. This means the public unique strategy is not currently backed by a distinct no-duplicate iterator path in the pinned source. The Harness must not advertise unique selection as working until a regression fixture proves it or a reviewed compatibility patch is applied and tested.

## Platform acceptance matrix

| Target | Automated build/integration | Real installation and smoke test | Current release decision |
|---|---|---|---|
| Windows x64 | Required | Required | Development preview only until evidence is attached |
| Windows ARM64 | Required on native build/runtime path | Required on native ARM64 device | Development preview only until evidence is attached |
| macOS Apple Silicon | Universal package and arm64 runtime required | Required on Apple Silicon Mac | Development preview only until evidence is attached |
| macOS Intel | Universal package and x64 runtime required | Required on Intel Mac | Development preview only until evidence is attached |
| Windows x86 (32-bit) | Not in current target matrix | Not applicable | Unsupported; do not advertise compatibility |

## Latest verified evidence

- Latest documentation update commit: `78f98258f7aff1992d5b8a01922b97c1a85b4925` (2026-12-15). The desktop development release itself was built from Harness commit `83cc3d507850c4e128b52a2f0b3148e031c70756`.
- Pinned upstream: HttpRunner `v5.0.0-250818`, source commit `47996ed22fb19dd911e382002cceb898a2897f06`.
- CSV external dataset acceptance: Harness commit `ff7aecb69ef4ae5e868567aef52dff637b1701ae` (test added in `f4af752e98f39ad0f51718cae4660ad5d6947f9d`). Real upstream CLI fixture `parameterized-csv.yaml` passed on Linux, Windows and macOS in [Linux run 50183185291](https://github.com/win-123/httprunner-harness/actions/runs/50183185291), [Windows/macOS run 50183185292](https://github.com/win-123/httprunner-harness/actions/runs/50183185292). Logs explicitly report `testcase-passed` for `parameterized-csv.yaml` on all three OSes; the fixture asserts two CSV rows and their mapped request path/header/body values. This verifies the CSV dataset path only, not JSON/YAML dataset parity or all parameterization semantics.
- Same-commit supporting checks: source CI [50183185817](https://github.com/win-123/httprunner-harness/actions/runs/50183185817) passed validation/tests and source archive round-trip; four-platform runtime build [50183185239](https://github.com/win-123/httprunner-harness/actions/runs/50183185239) passed Windows x64/ARM64 and macOS x64/ARM64 jobs. Development runtime publication [50183185255](https://github.com/win-123/httprunner-harness/actions/runs/50183185255) had completed binary builds and was publishing its signed manifest when this evidence was recorded; do not treat publication as complete until the run finishes.
- Desktop development build run [49470940034](https://github.com/win-123/httprunner-harness/actions/runs/49470940034) completed successfully. Windows x64, Windows ARM64 and macOS Universal installers were packaged and published. The final release verifier downloaded the published assets and passed Ed25519 development-manifest signature, runtime SHA-256 and installer architecture checks.
- Development release: [httprunner-dev-49470940034-1](https://github.com/win-123/httprunner-harness/releases/tag/httprunner-dev-49470940034-1). This is a development release using a one-run ephemeral signing key, not a production signing configuration.
- Runtime platform test run [49470940035](https://github.com/win-123/httprunner-harness/actions/runs/49470940035) completed successfully for Windows and macOS runtime/workspace/history-lock jobs.
- Source CI run [49470939964](https://github.com/win-123/httprunner-harness/actions/runs/49470939964) completed successfully; the test job reported 626 passed and 0 failed, and the source bundle round-trip job passed.
- Documentation follow-up commits `f1a63496614d7a915e6f0c0a1c617eb210dd656c` and `78f98258f7aff1992d5b8a01922b97c1a85b4925` updated the README download pointer and manual acceptance evidence. Their subsequent CI runs are separate from the successful release-commit CI above; at the time of this update, CI for `78f9825` is queued and must not be described as passed.
- Automated packaging and runtime checks do not establish physical installation, first-launch initialization, upgrade, uninstall or offline behavior. Those require retained manual evidence from actual target machines.
- Windows x86 (32-bit) remains unsupported; current Windows targets are x64 and ARM64. macOS target is Universal (Intel x64 + Apple Silicon ARM64).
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
3. Complete macOS native real-engine validation for JSON inline arrays, step-level parameter injection and Loop ordering; execute the new random-strategy fixture from Harness commit `12caf0cd27ab72f43d39bd49cab074741077a3f4` on Linux, Windows and macOS. Verify the Harness unique compatibility patch and its no-duplicate real-engine regression fixture on Linux, Windows and macOS; keep mixed unique/random dimensions explicitly unverified. Do not mark random/unique or full parameterization parity accepted until exact behavior and report counts pass on all target OSes.
4. Add API parity fixtures for the highest-value workflow: request -> extract -> variable reuse -> assertion -> report.
5. Investigate Windows x86 (32-bit) feasibility as a separate compatibility decision; do not add an Electron ia32 target until the Node/Electron/runtime dependency chain is proven buildable and testable.


## Workflow execution result-directory constraints

The pinned HttpRunner CLI must retain its native working-directory and result-layout behavior. The upstream `hrp report` command expects a result folder containing `summary.json` and optionally `hrp.log`; documented examples use timestamped folders under `results/`. The `hrp run` CLI documents `--save-tests` but does not document a flag for redirecting the result folder. Therefore, do not relocate the entire HttpRunner working directory merely to isolate Summary reads, and do not assume a custom output-directory flag exists.

Harness currently executes each workflow testcase with the workspace as `cwd`, adds `--save-tests`, and resolves the Summary path emitted by HttpRunner. Its pre-execution content fingerprint currently checks only the workspace-root `hrp_summary.json`; timestamped summaries under `results/<timestamp>/` rely on the post-execution modification-time check. A low-resolution filesystem timestamp collision in that native result layout remains a known gap.

Next implementation should preserve the workspace `cwd` and native `results/` layout while snapshotting the relevant result entry before execution, then determine whether the reported Summary belongs to a newly created or changed execution result. The implementation must continue using bounded, no-follow file reads and workspace containment checks. Acceptance must cover an existing timestamped result, a newly created timestamped result with a colliding mtime, a reused/overwritten result path, concurrent workflow runs, and preservation of report/log/download/screenshot artifacts on Windows and macOS.


## Workflow Summary concurrency guard

Workbench now serializes HttpRunner execution and Summary snapshot/collection within a single Node.js process, keyed by the canonical workspace path. This protects parallel workflow runs launched by the same Workbench process, including runs that reuse the same native `results/` path. The lock is released after Summary collection and on execution or collection errors.

This is deliberately not described as a cross-process file lock. Node.js core does not expose a portable Windows/macOS advisory file-lock API; an atomic lock-directory/PID lease would need careful stale-owner recovery, PID-reuse handling and crash testing before it could safely gate production workflows. Separate Workbench processes sharing one workspace therefore remain outside the current guarantee. Do not claim cross-process isolation until a vetted native/advisory-lock implementation or an equivalent OS-level workspace ownership boundary has passed Windows and macOS crash/recovery tests.

Regression coverage now includes parallel runs sharing a Summary path and lock recovery after an engine failure. These tests still require a successful CI run before being counted as verified.


## Workflow testcase overlay crash-recovery boundary

Workflow context injection creates uniquely named `harness-workflow-<uuid>.<yaml|json>` files beside the source testcase so HttpRunner can resolve them from the unchanged workspace. Normal completion removes the overlay. Cleanup verifies the file is still a regular file with the recorded device/inode/birth-time identity and expected SHA-256; if it was replaced or modified, cleanup fails closed and preserves the current path contents.

A process crash can leave an overlay behind. Do not implement startup cleanup by deleting every `harness-workflow-*` file: another Workbench process may still be executing it, and a user or external tool may have replaced a path with unrelated content. Filename age alone is not proof of ownership or inactivity. The current implementation does not automatically reclaim crash leftovers.

Before enabling automatic recovery, introduce an explicit per-run ownership record with an unguessable run identifier, canonical workspace identity, overlay path, file identity and content digest. The ownership record must be created atomically before it is relied on, updated/removed with crash-safe ordering, and protected against concurrent Workbench processes. Recovery must prove that the owning process/run is no longer active and revalidate the overlay identity and digest before deletion. If ownership is ambiguous, preserve the file and surface a diagnostic rather than deleting it.

Required acceptance before automatic cleanup:
- [ ] Two independent Workbench processes can create overlays in one workspace without claiming or deleting each other's files.
- [ ] Force-terminating one process leaves a recoverable ownership record; restarting Harness can identify only that process's abandoned run.
- [ ] Restart cleanup preserves an overlay owned by a still-running process.
- [ ] Replaced, modified, symlinked, or identity-mismatched overlay paths are never deleted.
- [ ] Windows and macOS tests cover abrupt termination, restart, concurrent startup and cleanup races.
- [ ] Cleanup failures are visible in diagnostics and do not overwrite the original workflow failure.

Until all of these pass, abandoned overlays are a known, bounded disk-cleanup limitation; safety takes precedence over speculative deletion.


### Ownership-record implementation status

Each newly created testcase overlay now gets a sibling `harness-workflow-<runId>.owner.json` record created with exclusive file creation (`wx`), restrictive permissions, and file sync. The record contains a schema version, run UUID, process PID, creation timestamp, canonical workspace and overlay paths, plus the overlay device/inode/birth-time identity and SHA-256 digest. It does not contain injected variable values or secrets.

Normal cleanup validates both the overlay and ownership-record identity/content before deleting either record. A modified/replaced owner record is preserved and causes cleanup to fail closed. The owner record is diagnostic ownership metadata only: PID and timestamp are not sufficient proof that a process is dead, and this implementation does not yet perform startup reclamation or cross-process liveness checks. Crash-left records remain for explicit future recovery work.


The owner-record validator now rejects unsupported schema versions, malformed run IDs, invalid PIDs/timestamps, non-absolute paths, malformed file identity/digest fields, workspace mismatches, overlay mismatches, and overlay paths outside the recorded workspace. This is structural validation only; it does not establish process liveness or authorize crash recovery.

### Cross-process owner liveness: platform decision (Round 281)

Node.js exposes the current process PID but does not provide a portable process-creation identity for an arbitrary PID. A PID-only probe (including `process.kill(pid, 0)`) cannot distinguish a still-running owner from a later process that reused the PID, and permission/inspection failures must not be treated as proof of exit.

Candidate native identity probes:

- **Windows:** open the target process with `PROCESS_QUERY_LIMITED_INFORMATION` and call `GetProcessTimes`; compare the returned creation `FILETIME` with the recorded owner start identity. The API documents that the handle requires query-information rights and returns process creation time. If opening/querying fails for access or policy reasons, the result is `UNKNOWN`, not `DEAD`. Reference: https://learn.microsoft.com/windows/win32/api/processthreadsapi/nf-processthreadsapi-getprocesstimes
- **macOS:** use the public SDK `libproc` interface (`proc_pidinfo` with `PROC_PIDTBSDINFO`) to obtain the process start-time field, after verifying the exact struct layout against the SDK headers used by each supported deployment target. A zero/short result or permission-limited inspection is `UNKNOWN` unless the platform contract proves the PID absent. Apple publishes the XNU `libproc` interface source: https://github.com/apple-oss-distributions/xnu/blob/main/libsyscall/wrappers/libproc/libproc.h

Decision: do not implement automatic crash cleanup in this round. Do not shell out to `ps`, PowerShell, or CIM as a correctness primitive; output formats, localization, permissions, and process races make them unsuitable as a security boundary. Do not add a native dependency until its source, build reproducibility, Windows x64/ARM64 and macOS x64/ARM64 artifacts, signing, packaging, and failure semantics are reviewed.

Before reclamation can be enabled, the owner record must include a platform-qualified process-start identity (not PID alone); a native helper must return exactly `ALIVE_MATCH`, `DEAD`, or `UNKNOWN`; `UNKNOWN` always preserves files. Recovery also needs an inter-process exclusive claim/lock with tested crash release semantics, followed by a second owner-identity check and the existing overlay identity/content verification immediately before deletion. A PID that exists with a different creation time is a different process and must not keep the old run alive.

Required native acceptance: same-process identity; active owner preserved; terminated owner detected; PID reuse simulated or deterministically mocked; access denied/inspection failure returns UNKNOWN; simultaneous recovery attempts serialize; process termination during claim/recheck; Windows x64/ARM64 and macOS Intel/Apple Silicon; signed packaged helper loads correctly. Until these pass, crash leftovers remain diagnostic and are not automatically removed.

## Cross-platform process identity helper architecture decision — Round 282

**Decision: use a small, separately executed native sidecar helper for process-start identity queries; do not introduce a Node native addon in this phase. This is an architecture decision only. No helper binary, automatic crash cleanup, or new dependency is implemented by this entry.**

### Why sidecar instead of Node-API addon

- The repository currently has no process-identity native implementation or native-addon build pipeline. `native/desktop-runtime/README.md` is a scaffold, not an implementation.
- A Node-API addon would be loaded into the Electron/Node process. Although Node-API provides ABI stability across supported Node versions, it does not remove the need to build, package, test, and sign each OS/architecture binary. A faulty native call also shares the host process failure boundary.
- A sidecar keeps Win32/libproc calls out of the Workbench process, can be versioned and smoke-tested independently, and can fail closed through a bounded request/response contract. It still requires explicit per-platform packaging and signing; it is not “write once, run everywhere”.
- Avoid adding Rust/N-API/FFI dependencies until a minimal helper prototype demonstrates a clear maintenance advantage. The current repository has no Rust/C/C++ toolchain or addon configuration in its desktop build path.

### Proposed helper contract

- Workbench invokes only a fixed, application-bundled executable path; never resolve the helper from PATH, never interpolate a shell command, and never accept a helper path from workspace data.
- Use a bounded JSON request/response over stdin/stdout, one request per process. Validate schema, protocol version, PID range, platform tag, and process-start identity format. Cap input/output bytes and execution time; terminate the helper on timeout and return UNKNOWN.
- Result states are exactly `ALIVE_MATCH`, `DEAD`, or `UNKNOWN`. `ALIVE_MATCH` means the current process at that PID has the recorded start identity; `DEAD` means the recorded process instance is positively known not to exist (including a confirmed PID reuse with a different start identity); every permission, API, parsing, helper, or platform ambiguity is `UNKNOWN`.
- Do not treat `process.kill(pid, 0)`, PID-only checks, process-name matching, shell commands, or task-list parsing as proof that an owner process has exited.
- Windows implementation candidate: open the PID with the narrowest query permission and compare `GetProcessTimes` creation FILETIME to the recorded value. Access denied, unexpected Win32 errors, or malformed data return UNKNOWN.
- macOS implementation candidate: use the supported `libproc` process-info API and validate the returned process start time against the recorded value on each supported macOS SDK/architecture. Short/zero results and ambiguous errors return UNKNOWN; validate exact semantics on supported OS versions before mapping an API result to DEAD.

### Build and release requirements before enabling the helper

- Build Windows x64 and ARM64 helper executables on native/verified runners.
- Build macOS Intel x64 and Apple Silicon ARM64 helpers; decide whether to package two thin executables or a verified universal executable. Do not infer universal support from the Electron app's universal packaging.
- Package helpers outside `app.asar` as application resources, resolve them relative to Electron's trusted `process.resourcesPath`, and verify expected file type, architecture, and version at startup.
- Sign nested macOS executables as part of the app signing flow and complete Developer ID notarization. Sign Windows helper executables with the production Authenticode identity. An unsigned development helper must not be represented as production-ready.
- Add CI that builds and executes each helper on its target OS/architecture, tests PID reuse and permission/error cases, verifies package contents and signatures, and records helper hashes.
- Keep crash recovery disabled until an inter-process exclusive claim protocol is implemented and tested. Even after helper delivery, UNKNOWN must preserve owner records and overlays; cleanup must revalidate owner-record identity and overlay file identity/content under the claim.

### Acceptance gate

The architecture is **DECIDED, NOT IMPLEMENTED**. Before any cleanup behavior is enabled, require native tests for live matching owner, exited owner, PID reuse, inaccessible process, helper timeout/crash, malformed protocol, concurrent Workbench instances, forced termination, and cleanup races on Windows x64/ARM64 and macOS x64/ARM64. Existing installer CI does not cover these new helper binaries.


## Real-engine verification status — 2026-12-18 (e7053ab)

- Harness branch HEAD is `e7053ab74220ed0b0d219b52f3a447e969a2632e`. Source CI run [50242855024](https://github.com/win-123/httprunner-harness/actions/runs/50242855024) completed successfully, including `npm test` and the Bash `pipefail` failure-propagation probe. Runtime platform run [50242854989](https://github.com/win-123/httprunner-harness/actions/runs/50242854989) completed with all 7 jobs successful.
- The real-engine Linux run [50242630526](https://github.com/win-123/httprunner-harness/actions/runs/50242630526) and native Windows/macOS run [50242630661](https://github.com/win-123/httprunner-harness/actions/runs/50242630661) were still `in_progress` at the latest check. Their active steps are the real testcase execution steps; the log upload steps have not run and no artifacts are available yet. The GitHub job-log retrieval endpoint returned `BlobNotFound`, which is a log retrieval limitation and not a test result.
- These engine runs execute Harness commit `f7b7419904b916fde842ac765402602ca93f8658` (the pipefail correction in both engine workflows); they do not execute `e7053ab`, which only adds the independent CI pipefail regression probe. Do not attribute their eventual results to a different commit.
- The real-engine fixture now includes random sampling (12 requests from configured values), unique selection (five values exactly once despite `limit: 12`), and mixed unique/random dimensions (five unique sequential IDs, with random IDs restricted to their configured set). These assertions are present in the test script, but this run has not yet supplied execution evidence. Keep random and mixed behavior NOT VERIFIED until the corresponding `testcase-passed` log entries and final job conclusions are available on all target OSes.
- The source workflow's pipefail probe and the seven runtime-platform jobs passing do not establish HttpRunner real-engine compatibility. Full CLI parity and the broader compatibility matrix remain separate release gates.

## CI and four-platform build verification — 2026-12-18 (dec67d0)

- Harness commit `dec67d0d7efa7dfd5723d1ed6e2fde1995cdb46d` fixes the over-escaped regular expression in the all-random-override real-engine fixture. The previous Linux run [50244014024](https://github.com/win-123/httprunner-harness/actions/runs/50244014024) failed during JavaScript module parsing with `SyntaxError: Invalid regular expression flags`, before executing the engine fixture. This was a test-script syntax failure, not evidence of an HttpRunner engine behavior failure.
- Source CI [50244206891](https://github.com/win-123/httprunner-harness/actions/runs/50244206891) completed successfully. The test log reports 743 tests, 742 passed, 0 failed and 1 skipped; the source bundle job also passed.
- Four-platform HttpRunner runtime build [50244206881](https://github.com/win-123/httprunner-harness/actions/runs/50244206881) completed successfully for Windows x64, Windows ARM64, macOS x64 and macOS ARM64. The four runtime binaries were uploaded as workflow artifacts. This proves build success only, not native execution or desktop installation.
- Real-engine Linux run [50244206979](https://github.com/win-123/httprunner-harness/actions/runs/50244206979) and native Windows/macOS run [50244206906](https://github.com/win-123/httprunner-harness/actions/runs/50244206906) were still in progress at the latest check. Linux had reached the managed-runtime and real-testcase execution step; macOS had reached real-engine execution; Windows was still building its native CLI. The job-log endpoint returned `BlobNotFound` while these jobs were active; this is not a test conclusion.
- Desktop development build [50244206877](https://github.com/win-123/httprunner-harness/actions/runs/50244206877) passed source validation and was building the four packaged runtime targets. Production installer run [50244206878](https://github.com/win-123/httprunner-harness/actions/runs/50244206878) passed source validation but skipped the package matrix because the production runtime manifest signing public key is not configured. No new installer or release is established by this run.
- Parameterization behavior introduced or corrected in this change set—including all-random overrides under global unique mode, mixed unique/random selection, and random selection—remains NOT VERIFIED until the real-engine fixture logs and final conclusions are available for Linux, Windows and macOS. CI success and cross-platform binary compilation do not satisfy that gate.


## Development runtime publication and installer status — 2026-12-18 (Harness 10dd08c)

- Development workflow [50256608731](https://github.com/win-123/httprunner-harness/actions/runs/50256608731) successfully built and published the four platform runtime binaries and a signed development manifest in release [httprunner-dev-50256608731-1](https://github.com/win-123/httprunner-harness/releases/tag/httprunner-dev-50256608731-1). The release currently contains `manifest.json`, macOS x64/arm64 runtime binaries, and Windows x64/arm64 runtime executables. These are runtime assets, not desktop installers; do not present this release as a complete installable desktop application.
- At the latest status check (2026-12-18 08:29 UTC), Windows x64 and Windows ARM64 development installer jobs had reached the desktop-installer build step; macOS Universal installer job remained queued. No installer upload or final package verification was recorded yet. Recheck the workflow and release assets before claiming installers are available.
- Native real-engine workflow [50256608769](https://github.com/win-123/httprunner-harness/actions/runs/50256608769) remained in progress on both Windows and macOS during the same check. The real-engine execution steps were active, log-upload steps pending, and no native integration artifacts were available. Parameterization cases in this run must remain NOT VERIFIED until both jobs finish successfully and their logs establish the expected request counts and values.
- Runtime platform test workflow [50256608837](https://github.com/win-123/httprunner-harness/actions/runs/50256608837) remained pending with no jobs assigned. Do not treat the pending workflow as a pass.
- Production installer packaging remains a separate gate: `desktop-build.yml` skips its production package matrix unless repository Actions variable `HTTPRUNNER_RUNTIME_MANIFEST_PUBLIC_KEY` is configured and the published production manifest verifies against that trust anchor. The one-run development signing manifest does not satisfy the production signing/notarization or physical-installation gates.


## Windows development installer publication — 2026-12-18 (workflow 50256608731)

- The Windows x64 and Windows ARM64 development installer jobs completed successfully. Both passed the workflow's packaged-application architecture check and expected-output verification, and both installer artifacts were uploaded.
- The publish job verified that both Windows architecture artifacts were present and completed successfully. Development release [httprunner-dev-50256608731-1](https://github.com/win-123/httprunner-harness/releases/tag/httprunner-dev-50256608731-1) now contains:
  - `HttpRunner.Harness-0.2.0-x64.exe` — 102,116,227 bytes; SHA-256 `8041d411f45dde911fe69dbbccfb16a519d5b6741c8b1c646693e505da62c160`.
  - `HttpRunner.Harness-0.2.0-arm64.exe` — 97,829,114 bytes; SHA-256 `754d4d5bc663efc1e4a0d3850cfcc5c2c9f5eed5a392fb06261c2c1b87bb0a21`.
- These are development installers with the workflow's ephemeral development runtime trust anchor, not production-signed releases. Artifact build, architecture and upload verification are CI evidence; physical installation, first launch, runtime initialization, upgrade and uninstall remain NOT VERIFIED.
- The macOS Universal installer job in the same workflow was still queued at this check; no DMG/ZIP was present in the release. Native Windows/macOS real-engine integration run [50256608769](https://github.com/win-123/httprunner-harness/actions/runs/50256608769) was also still in progress, with no final job conclusions. Do not claim macOS packaging or native integration acceptance from these Windows installer results.


## macOS Universal development installer publication — 2026-12-18 (workflow 50256608731)

- The macOS Universal installer job completed successfully. It verified that the packaged app contains both Mach-O architectures, checked the expected installer outputs, and uploaded the installer.
- The macOS publish job and the final published-release verification job also completed successfully. The final verification downloaded the exact release assets and passed manifest signature, runtime hash, and installer architecture checks.
- Development release [httprunner-dev-50256608731-1](https://github.com/win-123/httprunner-harness/releases/tag/httprunner-dev-50256608731-1) now contains:
  - `HttpRunner.Harness-0.2.0-universal.dmg` — 202,416,701 bytes; SHA-256 `0597e5455b1d0e06b767d90d4260309dddfdff195d8fb0431c1ad87a7984b597`.
  - `HttpRunner.Harness-0.2.0-universal.zip` — 196,047,696 bytes; SHA-256 `32fe992bc0d64d4cec5d907971ee8cb540f61408d539297e2732a34ab33c8291`.
- This supersedes the earlier queued/not-yet-published macOS installer status above. Together with the previously recorded Windows x64 and ARM64 installers, the development release now has install packages for Windows x64/ARM64 and macOS Universal.
- These remain development-preview packages using an ephemeral development trust anchor, not production-signed releases. CI packaging, architecture, asset publication, manifest signature, and runtime hash checks passed. Physical installation, first launch, managed-runtime initialization, upgrade, uninstall, and macOS Gatekeeper/notarization behavior remain NOT VERIFIED.
- Native real-engine integration run [50256608769](https://github.com/win-123/httprunner-harness/actions/runs/50256608769) was still in progress at this check on Windows and macOS. Runtime platform tests [50257724612](https://github.com/win-123/httprunner-harness/actions/runs/50257724612) remained pending with no jobs assigned. Neither is a pass.
- CI run [50257724623](https://github.com/win-123/httprunner-harness/actions/runs/50257724623) completed successfully, including the workspace test suite and source-archive round-trip validation.


## Cross-platform runtime/workbench verification update — 2026-12-18 (workflow 50258463126)

- Runtime Platform Tests [50258463126](https://github.com/win-123/httprunner-harness/actions/runs/50258463126): six matrix jobs completed successfully: Windows runtime tests, macOS runtime tests, Windows workspace-file tests, macOS workspace-file tests, Ubuntu workbench-history-lock tests, and Windows workbench-history-lock tests.
- The remaining macOS workbench-history-lock job was still queued at the latest inspection. The workflow is therefore not yet fully accepted; do not mark the entire matrix passed until that seventh job completes successfully.
- The Windows workspace-file test log reports 9/9 passing, including traversal/absolute-path/symlink-escape rejection, bounded preview, and SHA-256 metadata. The macOS process-identity/runtime test log reports 21/21 passing. These are platform-specific automated checks, not physical desktop installation evidence.
- CI [50258463457](https://github.com/win-123/httprunner-harness/actions/runs/50258463457) completed successfully: 742 passed, 1 skipped, 0 failed; source archive upload/download round-trip verification also passed.
- Native real-engine integration [50256608769](https://github.com/win-123/httprunner-harness/actions/runs/50256608769) remained in progress on both Windows and macOS. Both platforms completed upstream checkout, compatibility patch, workspace dependency installation, and native CLI compilation; the real engine/workflow integration step had not completed. Parameterization and end-to-end HttpRunner compatibility remain NOT VERIFIED pending final job results and integration logs.


## Native real-engine integration acceptance — 2026-12-18 (Harness 30a31745)

- Harness commit 30a31745bcf223be326e96d4804b679545cf572c fixes WebSocket fixture process cleanup by compiling the Go fixture into a standalone executable, spawning that executable directly, and waiting for its exit during teardown. This avoids leaving a compiled child process behind when terminating the go run wrapper.
- Native integration workflow [50261479143](https://github.com/win-123/httprunner-harness/actions/runs/50261479143) completed successfully on both Windows and macOS. Windows job 155020955722 and macOS job 155020956097 each passed native HttpRunner CLI compilation and the complete real-engine/workflow integration step. The uploaded artifacts httprunner-integration-Windows and httprunner-integration-macOS were downloaded and their integration.log files inspected; both final JSON summaries report status: passed, runtime v5.0.0-250818, and upstream source 47996ed22fb19dd911e382002cceb898a2897f06.
- On both OSes, the logs record successful real-engine checks for JSON/YAML testcase variable injection; Keploy HTTP recording conversion followed by real HttpRunner execution; extraction and URL reuse; HTTP 404 validation; JSON/query/header/cookie/auth/form/multipart/download request shapes; response header/cookie extraction; Cartesian, CSV, inline, random, unique, mixed unique/random and step-level parameterization fixtures; project .env loading and variable precedence; isolated Python custom functions and setup/teardown hooks; failed-run overlay cleanup; workflow summary extraction and login-token handoff; overlay cleanup after cancellation and timeout; source testcase immutability; and real upstream UIXT MCP initialize, tools/list, list_available_devices tools/call and managed shutdown.
- The three unique/random regression fixtures all report testcase-passed on both Windows and macOS: five unique values with a requested limit of 12; mixed unique/random dimensions with the unique IDs each observed once and random IDs constrained to the configured set; and all-random strategy overrides under global unique mode. This upgrades those specific fixture behaviors from NOT VERIFIED to CI VERIFIED on Windows/macOS. It does not establish distribution guarantees or full parameterization/report parity.
- Linux real-engine workflow [50261479176](https://github.com/win-123/httprunner-harness/actions/runs/50261479176) separately completed successfully for the CLI version/command-surface smoke check; its uploaded log did not run the full testcase matrix. Do not describe the Linux result as full real-engine integration parity.
- These results are automated integration evidence on Windows and macOS CI runners, not MANUAL VERIFIED evidence on physical end-user machines. Full CLI parity, YAML/JSON round-trip preservation, HTTP/2/RPC, browser/mobile automation, performance, broad plugin discovery, complete assertion catalog, production signing/notarization and physical installation/upgrade/uninstall remain separate NOT VERIFIED or BLOCKED gates.
- Desktop development packaging workflow [50261479119](https://github.com/win-123/httprunner-harness/actions/runs/50261479119) has successfully built the four platform HttpRunner runtimes and published its ephemeral development runtime manifest; Windows x64/ARM64 installer packaging jobs are still running and macOS Universal packaging is queued at the time of this entry. Do not claim a new installer release until packaging, output verification, upload and final release verification complete.
- Runtime platform workflow [50261479132](https://github.com/win-123/httprunner-harness/actions/runs/50261479132) is still pending with no jobs assigned. An earlier run [50259219556](https://github.com/win-123/httprunner-harness/actions/runs/50259219556) has six jobs completed successfully but still has two macOS workspace/history-lock jobs queued; neither pending workflow is a complete pass.
- Production installer signing remains separate from ephemeral development signing. The production package workflow previously skipped its package matrix because the production manifest public-key configuration was absent. Physical install, first launch, managed-runtime initialization, upgrade/uninstall and macOS Gatekeeper/notarization still require explicit evidence.

## Cross-process workspace execution lock — implementation status (2026-12-18)

- The workbench now uses a filesystem-backed workspace execution lock rather than only a process-local queue. The lock canonicalizes the workspace path with `realpath`, serializes independent local processes, polls for acquisition with cancellation and a bounded wait, and uses a heartbeat/stale interval to recover a lock left by a terminated process.
- Lock-loss notification is combined with the caller's cancellation signal and propagated to the engine service. Releasing the lock is idempotent; the release path now removes the abort listeners registered by the combined-signal helper.
- Automated regression coverage is in `apps/workbench/test/workspace-execution-lock.test.mjs`: six competing child processes, abort while waiting, bounded timeout, and stale-lock recovery after forced child termination.
- Implementation commits: [ce28c7c](https://github.com/win-123/httprunner-harness/commit/ce28c7cd3c05f9d73e67ef976896afe239eb5403), [d2e700d](https://github.com/win-123/httprunner-harness/commit/d2e700db5d19587c2c35712ffa5a0e1930dcd07f), and [62c2297](https://github.com/win-123/httprunner-harness/commit/62c2297085309bc1a90ecd30aa387f8322da916a).
- Verification status: **IMPLEMENTED; Windows and macOS CI VERIFIED**. Native-platform workflow [50266263906](https://github.com/win-123/httprunner-harness/actions/runs/50266263906) completed successfully on attempt 3. Both Windows and macOS cross-process workspace execution lock jobs passed. The macOS job log confirms all four test cases passed: independent process serialization, abort while waiting, bounded timeout, and stale-lock recovery after forced child termination (4 passed, 0 failed). Other runtime, workspace-file and history-lock matrix jobs also completed successfully. This is CI evidence on hosted runners, not physical end-user-device acceptance.
- Scope limitation: this is a same-machine local filesystem coordination mechanism. Network filesystems and cross-host locking semantics are not claimed or accepted by this test suite.

## Development release verification addendum (2026-12-19)

- Desktop development build workflow [50266113336](https://github.com/win-123/httprunner-harness/actions/runs/50266113336) completed successfully on source commit `62c2297085309bc1a90ecd30aa387f8322da916a`. Its four HttpRunner runtime builds (Windows x64/ARM64 and macOS x64/ARM64), ephemeral development runtime publication, Windows installer packaging, macOS Universal installer packaging, and final release asset verification all passed.
- Verified development release: [httprunner-dev-50266113336-1](https://github.com/win-123/httprunner-harness/releases/tag/httprunner-dev-50266113336-1).
- Published desktop assets and SHA-256:
  - `HttpRunner.Harness-0.2.0-x64.exe`: `97a6c742d8c2994044b06382083fbabb8940aa559d68f553ab532b81b2f71623`
  - `HttpRunner.Harness-0.2.0-arm64.exe`: `e4af442a8e9adee9d338c3a081fb1479f26b875309c5a9987219340fa5558b0f`
  - `HttpRunner.Harness-0.2.0-universal.dmg`: `5185c90781383ca9537ba23981126459cdd41d10bdd9ebe39a0bc378f0a1fe58`
  - `HttpRunner.Harness-0.2.0-universal.zip`: `0c0744a8c6b7d880396c30f135d7699c7044709f248b7516edebb455d4be65c0`
- These are **development builds**, not production-signed/notarized releases. Automated packaging and asset verification do not establish physical installation, first-launch runtime initialization, upgrade/uninstall or macOS Gatekeeper acceptance.
- The latest general CI workflow [50266263861](https://github.com/win-123/httprunner-harness/actions/runs/50266263861) passed both validation/test and source-bundle jobs on commit `cc9699d69d3abe251db86cc022dbcb062b769f7a`.

## Cross-platform workspace lock acceptance (2026-12-19)

- Native-platform workflow [50266263906](https://github.com/win-123/httprunner-harness/actions/runs/50266263906) completed successfully on attempt 3 for commit `cc9699d69d3abe251db86cc022dbcb062b769f7a`.
- Windows and macOS workspace execution lock jobs both passed. The macOS job log records all four tests passing: independent Node.js process serialization, abortable waiting while preserving the active lock, bounded acquisition timeout, and stale-lock recovery after forced process termination. Result: 4 passed, 0 failed.
- Runtime tests, workspace file tests and Workbench history-lock matrix jobs also completed successfully in this workflow.
- This verifies the covered behavior on hosted Windows/macOS CI runners. It does not replace physical-machine application installation and runtime lifecycle testing.

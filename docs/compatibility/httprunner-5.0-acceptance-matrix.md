# HttpRunner 5.0 Compatibility Acceptance Matrix

> Status is evidence-based. A capability is not marked PASS merely because an adapter, UI control, or test fixture exists.
>
> Pinned upstream source: `httprunner/httprunner` commit `47996ed22fb19dd911e382002cceb898a2897f06`.
> Harness native acceptance workflow: `.github/workflows/httprunner-native-integration.yml`.
> Main executable acceptance script: `scripts/runtime/verify-engine-integration.mjs`.

## Status definitions

- **PASS (Windows)** — the real pinned `hrp` binary completed the corresponding native integration job on Windows.
- **PARTIAL** — representative paths are tested, but the full command/flag matrix, boundary behavior, or platform coverage is not proven.
- **NOT_TESTED** — no reliable execution evidence has been recorded for this capability.
- **NOT_SUPPORTED** — the Harness intentionally does not expose or implement this capability.

A PASS on one operating system does not imply PASS on another. A cancelled or skipped job is not a pass.

## Latest desktop release evidence (2026-12-25)

| Evidence | Result | Interpretation |
|---|---|---|
| Development build run `51746479258`, commit `0829f864ccd4b55db0c0ebd416f0e70d60c01543` | PASS | Source validation and repository tests completed successfully. This is source/build evidence, not a complete HttpRunner 5.0 functional acceptance run. |
| Embedded runtime builds in run `51746479258` | PASS | darwin-x64, darwin-arm64, win32-x64 and win32-arm64 runtime build jobs completed successfully. |
| macOS Universal packaging job `159970612276` | PASS | Universal app contains both Mach-O architectures; packaged HttpRunner workspace modules were verified inside `app.asar`; expected installer outputs were present. |
| macOS development release publication job `159978705403` | PASS | DMG and ZIP assets were uploaded to prerelease `httprunner-dev-51746479258-1`. DMG size: 403,000,324 bytes; ZIP size: 392,484,535 bytes. |
| Published development release verification job `159979041268` | PASS | The workflow's published-release asset verification completed successfully. |
| Native HttpRunner 5.0 functional acceptance on macOS | NOT_TESTED | Universal packaging and embedded runtime checks do not prove real native execution of all HttpRunner capabilities on macOS. Keep this separate from packaging status. |
| Full HttpRunner 5.0 command/flag parity | NOT_TESTED | The existing CLI matrix remains partial; no complete golden command/flag/exit-code matrix is established by this desktop release. |

The historical evidence rows below record earlier workflow snapshots and should not be interpreted as the latest release state.

## Latest native-engine evidence (2026-12-26)

| Evidence | Result | Interpretation |
|---|---|---|
| Native HttpRunner integration run [#51885316277](https://github.com/win-123/httprunner-harness/actions/runs/51885316277), Harness commit `23861114552d88a0847d02d078944178a9264089` | PASS | The native integration workflow completed successfully. The macOS job built and ran the pinned HttpRunner engine, verified the XTDriver external MCP call contract without physical devices, checked configured external MCP host and Parser round-trip behavior, and executed the real engine/workflow integration. The Windows real-engine job also passed. |
| macOS native integration log artifact [`httprunner-integration-macOS.zip`](https://github.com/win-123/httprunner-harness/actions/runs/51885316277/artifacts/17888401166) | AVAILABLE | Retained platform log evidence for the successful macOS native integration job. |
| Source CI run [#51887135758](https://github.com/win-123/httprunner-harness/actions/runs/51887135758), commit `1439e273b1cad59c04773a0e5b6999fd202bafc7` | PASS | Repository CI completed successfully after the workflow runner update. |
| Runtime platform tests run [#51887135733](https://github.com/win-123/httprunner-harness/actions/runs/51887135733), commit `1439e273b1cad59c04773a0e5b6999fd202bafc7` | PASS | Runtime platform test workflow completed successfully. |
| Development macOS Universal packaging run [#51885316266](https://github.com/win-123/httprunner-harness/actions/runs/51885316266) | IN_PROGRESS | Runtime staging and native helper build completed. The Electron installer build remains in progress; Universal Mach-O verification, packaged workspace-module verification, installer-output verification and DMG upload are still pending. This is packaging evidence only, not a functional compatibility result. |

## Evidence snapshot

| Evidence | Result | Interpretation |
|---|---|---|
| Native HttpRunner integration run `51733023775`, Windows job `159926311863` | IN_PROGRESS | Native Go CLI build is still running; no functional result is available yet. |
| Native HttpRunner integration run `51733023775`, macOS job `159926312078` | QUEUED | macOS native-engine compatibility remains unverified until the job completes. |
| Real HttpRunner CLI run `51733023719`, Linux job `159926320379` | IN_PROGRESS | Pinned CLI build is running; this is additional CLI evidence, not desktop-platform acceptance. |
| Source validation run `51733023706` for commit `64aed19` | PASS | `Validate and test` completed successfully. The source-bundle job was cancelled and is not counted as a pass. |
| Four-platform runtime build run `51733023748` for commit `64aed19` | PASS | Windows x64, Windows ARM64, macOS x64 and macOS ARM64 cross-build jobs all completed successfully. This proves runtime build output, not native functional acceptance. |
| Production installer run `51733023752` for commit `64aed19` | DEFERRED | Source validation passed; the workflow explicitly deferred production packaging because signing configuration is unavailable. No production installer artifact was produced. |
| Development packaging run `51733023761` for commit `64aed19` | IN_PROGRESS | Source validation passed; four embedded runtime builds were still running at the latest inspection. No new installer artifact is claimed. |
| Production installer run `51731078543` for commit `96a7aa6` | SKIPPED | Source validation and signing-configuration check passed, but the package job was skipped; no production installer artifact was produced. |
| Development build run `51731078554` for commit `96a7aa6` | INCOMPLETE at latest inspection | All four embedded runtime builds (darwin-arm64, darwin-x64, win32-arm64, win32-x64) and ephemeral runtime signing completed successfully. Windows x64/ARM64 packaging jobs were in progress and macOS Universal packaging was queued. Do not infer installer availability until artifacts are verified. |
| Runtime platform run `51731078468` for commit `96a7aa6` | CANCELLED | The run was cancelled and returned no job records or artifacts; it provides no platform-test evidence. |

## Capability matrix

| Area | Current evidence in Harness | Status | Remaining acceptance work |
|---|---|---|---|
| Pinned HttpRunner runtime | Runtime manifest signature, version/source-commit pinning, binary integrity and startup are exercised by the native workflow. | PASS (Windows) / PARTIAL (macOS) | Complete macOS native run and all supported architecture runtime checks. |
| CLI command discovery | The native script checks root help, each public root command's help, `convert` and `run` option markers, `pytest`/`report`/`server`/MCP help, and device-independent `adb`/`ios` subcommand help (14 mobile help cases). It also generates bash/zsh/fish completion scripts. | PARTIAL | Help discovery is not behavioral parity: execute each command's meaningful paths, verify exit codes/stdout/stderr, filesystem side effects, cancellation and environment handling; test generated completion scripts in real shells. |
| `run` CLI flags | Help acceptance checks representative flags: failure handling, request-log suppression, HTTP statistics, plugin logs, proxy, saved tests, HTML report, case timeout, MCP config and popup handler. | PARTIAL | Build a golden flag matrix from the pinned CLI and exercise every supported flag, incompatible combinations and error cases. |
| `convert` CLI | The native script has real conversion and generated-test execution fixtures for JSON, YAML, HAR, Postman Collection v2.0/v2.1 and cURL. The explicit input/output coverage is recorded below. | PARTIAL | Run the native acceptance workflow on Windows and macOS, retain logs, and complete remaining CLI error/output-path and edge-case acceptance. |
| Project scaffold | Real `startproject` invocation checks project metadata, default Python plugin, environment/configuration files and sample testcases. | PASS (Windows) | Complete overwrite/conflict and alternative scaffold-mode coverage on macOS and Windows. |
| JSON testcase execution | Real hrp execution and workflow overlay validation are included. | PASS (Windows) | Expand syntax/schema edge cases and record parity against upstream fixtures. |
| YAML testcase execution | Real hrp execution and YAML/JSON round-trip cases are included. | PASS (Windows) | Expand anchors, aliases, multiline values, invalid YAML and schema edge cases. |
| HTTP request construction and assertions | Local fixture captures request methods, query, headers, cookies and bodies; positive and negative validation cases are exercised. | PASS (Windows), representative | Expand all supported body encodings, multipart edge cases, assertion operators and response types. |
| Variable extraction and reuse | A multi-step API fixture extracts a response value and reuses it in a later request. | PASS (Windows) | Add nested values, missing values, type coercion and scope/precedence cases. |
| Python `debugtalk.py` plugin | Real generated/custom Python function is invoked through the embedded project Python environment. | PASS (Windows), representative | Complete dependency isolation, import/error propagation and platform parity cases. |
| Project environment/config variables | Real-engine fixtures verify project-root `.env` precedence over workflow overlay, `config.environs` and `config.variables`, plus an explicit child OS environment override over `.env`; parameterized values override config variables and step-local variables override parameter values. Workbench project switching has a regression test for active workspace and `HTTPRUNNER_HARNESS_WORKSPACE` synchronization, including rejected paths. | PARTIAL | Complete documented OS environment / `.env` / project config / workflow overlay precedence cases, and run the native tests on Windows and macOS. |
| HTML report generation | Real `hrp report` generates a non-empty HTML report; missing-summary behavior is checked. | PASS (Windows) | Verify report assets, large reports, failure details and cross-platform output. |
| HTTP/2 | A local HTTP/2 fixture is started and exercised by the native integration script. | PASS (Windows), representative | TLS variants, certificate errors and macOS execution. |
| Proxy and authentication | Local proxy and authentication fixtures capture forwarded requests and authorization. | PASS (Windows), representative | Proxy auth, HTTPS proxy and full supported auth scheme matrix. |
| Form, file upload and download | Local fixture captures form fields and multipart upload; download fixture validates saved bytes/checksum. | PASS (Windows), representative | Large files, filename encodings, interrupted transfer and boundary cases. |
| Response headers/cookies/metadata | Fixtures expose response headers and cookies for follow-up requests. | PASS (Windows), representative | Complete extraction syntax and persistence/scope matrix. |
| Timeout and cancellation | Slow local endpoint and cancellation/cleanup paths are exercised. The independent supervisor launches the managed process in its own POSIX process group. On Windows it now attempts to attach the child to a persistent native Job Object guard configured with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`; closing the guard pipe during supervisor shutdown releases the Job Object and terminates assigned processes/descendants. If the helper is unavailable or assignment fails, the existing `taskkill /T` escalation remains as fallback. Native smoke coverage checks Job Object assignment and termination of the assigned process plus a descendant started after assignment when the guard closes; POSIX regression tests cover descendant cleanup after supervisor disconnect and after direct-child natural exit. Windows fast-spawn assignment race, descendant, nested-job and packaged end-to-end coverage remain outstanding. | PARTIAL (test added; execution pending) | Execute the process-tree test and prove deterministic timeout semantics on native macOS and Windows. |
| MCP integration | Native script checks MCP stdio handshake, tool discovery/call and external MCP contract/parser scenarios. | PASS (Windows), representative | Full configuration, transport, auth, malformed server and lifecycle matrix. |
| WebSocket / UI automation / mobile automation / load testing | Upstream v5 includes broader capabilities, but the available evidence snapshot does not establish complete Harness workflows for these areas. | NOT_TESTED for full Harness parity | Decide and document Stage 1 scope, then add real end-to-end acceptance per supported capability. |
| Complete CLI parity | Current script explicitly describes its help checks as discovery/representative checks, not full flag and exit-code parity. | NOT_TESTED | Release gate: complete golden command/flag/exit-code matrix. |
| macOS native engine | Latest known native job was cancelled. | NOT_TESTED | Re-run native integration on macOS and retain logs/artifacts. |

## Convert input/output coverage (script inventory)

The table below is based on explicit calls and assertions in `scripts/runtime/verify-engine-integration.mjs`. “Fixture + execution” means the script invokes the pinned `hrp convert`, checks the generated artifact, and executes the generated testcase through the managed runtime (or managed pytest for Pytest output). This is source-level test coverage, not evidence that the latest commit's workflow has run successfully.

| Input format | JSON output | YAML output | Pytest output |
|---|---|---|---|
| HttpRunner JSON | Fixture + execution | Fixture + execution | Fixture + managed pytest execution |
| HttpRunner YAML | Fixture + execution | Not listed as a supported conversion path; same-format rewrite is not assumed | Fixture + managed pytest execution |
| HAR | Fixture + execution | Fixture + execution | Fixture + managed pytest execution |
| Postman Collection v2.1 | Fixture + execution | Fixture + execution | Fixture + managed pytest execution |
| Postman Collection v2.0 | Fixture + execution | Fixture + execution | Fixture + managed pytest execution |
| cURL | Fixture + execution | Fixture + execution | Fixture + managed pytest execution |

Additional negative and operational cases include malformed JSON/YAML/HAR/Postman/cURL input, missing input/output paths, profile parsing failures, batch conversion, symlink handling, overwrite behavior and output-directory errors. HAR selection and multipart fidelity have separate fixtures.

Acceptance remains PARTIAL until the native workflow has actually completed on supported platforms and its logs are reviewed. Do not treat source-level fixture presence, CLI help discovery, queued/pending jobs or missing workflow records as a passing runtime result.

## CLI discovery coverage (script inventory)

The current native acceptance script contains these command-surface checks. This inventory records what the script actually checks; it does not imply that every command is fully usable through the desktop UI.

| CLI surface | Current automated coverage | Acceptance status |
|---|---|---|
| Root `hrp --help` | Checks the published root command names, including `adb`, `build`, `completion`, `convert`, `ios`, `mcp-server`, `mcphost`, `pytest`, `report`, `run`, `server`, `startproject`, and `wiki`. | PARTIAL |
| Root command help | Invokes help for each registered public root command; `convert` and `run` additionally assert representative option markers. | PARTIAL |
| `adb` / `ios` | 14 device-independent help cases cover root and selected subcommands/options without requiring attached hardware. | PARTIAL |
| `convert` | Help checks JSON/YAML/HAR/Postman/cURL inputs and JSON/YAML/Pytest outputs; separate fixtures exercise JSON/YAML conversion and error cases. | PARTIAL |
| `run` | Help checks representative flags; real fixtures exercise selected flags including proxy, logging, saved tests, HTML report, MCP config, auto-popup, HTTP stats, continue-on-failure and case timeout. | PARTIAL |
| `pytest`, `report`, `server`, `mcp-server`, `mcphost` | Help is invoked through the managed engine path. Real-engine fixtures convert and execute passing/failing pytest cases (including JUnit failure propagation); generate HTML reports and reject empty result folders; start the real `hrp server` on an ephemeral port, poll `/ping`, verify `/ping` and `/` response envelopes, stop and confirm the TCP port is released, restart and stop the same managed service. A new occupied-port fixture now asserts a bind collision produces a non-zero exit, useful diagnostics and no surviving child process; this new case is pending CI execution. MCP tests exercise stdio lifecycle and tool discovery/call. | PARTIAL |
| `completion` | Generates bash, zsh and fish completion output and checks recognizable markers. Generated scripts are not executed in interactive shells. | PARTIAL |
| `build`, `wiki` | Command help/discovery only; no complete behavioral workflow is asserted. | NOT_TESTED for full behavior |
| `startproject` | Real scaffold command is executed and generated project structure/configuration is checked. | PASS (Windows), representative |
| Full CLI argument/error parity | No complete golden matrix for every flag, flag combination, invalid input, exit code and output stream. | NOT_TESTED |

## Immediate release blockers

1. Run the native-engine workflow to completion on both Windows and macOS; preserve the per-platform integration logs.
2. Generate a machine-readable command inventory from the pinned `hrp --help` and each subcommand's `--help`.
3. Add golden tests for each supported command and flag, including expected exit code, stdout/stderr, cancellation and filesystem side effects.
4. Mark each upstream capability as either supported in the Harness, intentionally out of scope, or not yet implemented. Do not silently equate upstream CLI availability with a usable Harness feature.
5. Keep installer/runtime packaging checks separate from HttpRunner functional acceptance.

## Acceptance rule

The project may claim **“HttpRunner 5.0 core compatibility accepted”** only after the agreed Stage 1 items 1–6 have explicit scope, automated evidence and Windows/macOS results. Until then, describe the implementation as **partially accepted**, with the rows above as the current evidence snapshot.

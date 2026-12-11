# Desktop and Workbench Manual Acceptance

This checklist separates automated CI evidence from actual end-user installation and hardware evidence. Do not mark a row passed based only on a successful GitHub Actions build.

## Build under test

- Repository: `win-123/httprunner-harness`
- Development release: [httprunner-dev-48724426772-1](https://github.com/win-123/httprunner-harness/releases/tag/httprunner-dev-48724426772-1)
- Version: `0.2.0`
- Release assets: Windows x64 NSIS, Windows ARM64 NSIS, macOS universal DMG and ZIP.
- Runtime manifest: signed per-build Ed25519 manifest; verify the app downloads and validates it before trusting runtime binaries.

## Evidence rules

For every manual test record: date/time with timezone, OS version, device/CPU architecture, installer asset and SHA-256, app version, steps, expected result, actual result, and screenshot or log location. Redact tokens, passwords, cookies, private keys, and personal data. A build job or artifact upload is not an installation test.

Use these statuses only:

- **PASS**: performed on the stated physical/virtual machine and evidence retained.
- **FAIL**: performed and produced a reproducible defect; attach sanitized logs.
- **BLOCKED**: cannot be performed because the required machine, certificate, account, or physical device is unavailable.
- **NOT RUN**: not yet attempted.

## A. Windows x64 installation

- [ ] Record Windows edition/build and x64 CPU.
- [ ] Download the x64 NSIS installer from the release page; record SHA-256.
- [ ] Launch installer; document SmartScreen/Defender behavior. This development build is not publisher-signed, so a warning is expected.
- [ ] Install to a path containing spaces and non-ASCII characters.
- [ ] Launch from Start Menu and verify the app window appears.
- [ ] Confirm app data is stored under the expected per-user application-data directory.
- [ ] Launch workbench and verify the local service binds only to `127.0.0.1:4317`.
- [ ] Close the app and confirm child processes stop; relaunch and verify state is recoverable.
- [ ] Uninstall; record whether user data is retained and whether shortcuts are removed.

## B. Windows ARM64 installation

Repeat section A on a native ARM64 Windows device. Do not substitute x64 emulation for native ARM64 acceptance. Record whether the runtime manager selects the ARM64 runtime asset.

## C. macOS installation

Run on both Intel and Apple Silicon hardware where available.

- [ ] Record macOS version, hardware architecture, and installer SHA-256.
- [ ] Mount the universal DMG and copy the app to Applications.
- [ ] Document Gatekeeper behavior; this development build is not Developer ID signed or notarized.
- [ ] Launch and verify the app starts without a crash.
- [ ] On Apple Silicon, confirm the process/runtime architecture is appropriate; on Intel, confirm x64 execution.
- [ ] Verify localhost workbench access, app shutdown, relaunch, and uninstall behavior.
- [ ] Repeat with the ZIP asset if ZIP distribution is intended to be supported.

## D. Runtime acquisition and integrity

- [ ] Start with no preinstalled HttpRunner runtime.
- [ ] Confirm the app fetches the immutable manifest URL embedded in the build.
- [ ] Confirm Ed25519 signature validation succeeds before runtime installation.
- [ ] Confirm downloaded runtime hash matches the signed manifest.
- [ ] Confirm unsupported platform/architecture and corrupt or modified runtime artifacts fail closed with actionable errors.
- [ ] Disconnect network after successful installation and confirm documented offline behavior.
- [ ] Confirm runtime update does not overwrite a currently executing runtime.

Never disable signature or hash checks to make a test pass.

## E. Core HttpRunner workflows

Use a disposable local test project and a local/mock endpoint; do not point acceptance tests at production services.

- [ ] Import or create a supported HttpRunner testcase.
- [ ] Run one API testcase from the UI and from the CLI.
- [ ] Verify request method, URL, headers, query, body, variables, extraction, and assertions.
- [ ] Verify setup/teardown, referenced testcase, parameterization, and environment configuration.
- [ ] Verify pass/fail status, stdout/stderr, timing, and structured report.
- [ ] Export or open the generated report and confirm sensitive values are redacted where applicable.
- [ ] Run a deliberately failing assertion and confirm non-zero/failed status is represented correctly.
- [ ] Run a small browser automation example if browser dependencies are installed and supported.
- [ ] Verify performance-test entry points and limitations are accurately surfaced; do not claim performance parity without a measured run.

## F. MCP and device automation

- [ ] Verify MCP initialize, tools/list, managed shutdown, and reconnect.
- [ ] Verify a failed MCP shutdown does not permit stale device sessions to be reused.
- [ ] With a physical Android device, record model/OS, connection method, granted permissions, device discovery, and one low-risk read-only operation.
- [ ] With a physical iOS device and the required host tooling, record the same.
- [ ] Test a controlled failure and verify audit trail, recovery guidance, and high-risk confirmation gates.
- [ ] Do not mark hardware acceptance passed from MCP discovery tests alone.

## G. Historical report archive maintenance

- [ ] Inspect archive health with `GET /api/reports/archive/status` and `GET /api/reports/archive/diagnostics`.
- [ ] Create an unreferenced report archive and verify `POST /api/reports/archive/prune` removes it and reports reclaimed bytes.
- [ ] Corrupt an unreferenced archive and verify `POST /api/reports/archive/quarantine` moves it into the archive `.quarantine` directory without deleting its bytes.
- [ ] Verify quarantine skips reports referenced by retained run history.
- [ ] Verify a shared archive remains readable after deleting one referencing run and is removed only after the final reference is deleted.
- [ ] Confirm quarantined files are retained for manual inspection and are not silently counted as active archive quota usage.
- [ ] Verify archive diagnostics classify missing, corrupt, orphaned, and invalid-name files without modifying them.

## Acceptance summary

| Platform / area | Status | Evidence link | Tester / date |
|---|---|---|---|
| Windows x64 | NOT RUN | | |
| Windows ARM64 native | NOT RUN | | |
| macOS Apple Silicon | NOT RUN | | |
| macOS Intel | NOT RUN | | |
| Runtime integrity | NOT RUN | | |
| API testcase workflow | NOT RUN | | |
| Browser automation | NOT RUN | | |
| MCP lifecycle | CI-covered; manual pending | | |
| Android physical device | BLOCKED until device test | | |
| iOS physical device | BLOCKED until device test | | |

## Release gate

Do not label this development build production-ready until the supported desktop platforms have installation and runtime evidence, the core testcase workflows pass on real installations, production signing/notarization requirements are met, and device-dependent claims are backed by physical-device tests.

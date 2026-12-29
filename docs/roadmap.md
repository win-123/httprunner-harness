# httprunner-harness roadmap

## Phase 0 — foundation
- Establish repository and workspace conventions.
- Define architecture, UX, HttpRunner compatibility, and security boundaries.
- Pin and validate upstream revisions.

## Phase 1 — integration spike
- Launch DeepSeek Harness host locally.
- Register httprunner-harness plugin/adapter using documented Cordis extension points.
- Bundle official HttpRunner 5.0 Go binaries per OS/architecture; detect the app-managed runtime and version.
- Start the app-managed HttpRunner MCP server and dynamically discover tools; no global hrp/Go/Python installation.
- Invoke one safe tool; surface progress, structured result, errors, and cancellation.
- Verify on Windows and macOS.

## Phase 2 — useful desktop MVP
- Desktop shell and first-run verification/repair of bundled HttpRunner runtime.
- Project import and environment management.
- API request editor and testcase list.
- YAML/JSON source view with fidelity safeguards.
- Browser automation run timeline, screenshot, logs, and report links.
- AI assistant that proposes testcases and explains failures.
- Permission broker, approvals, and audit history.

## Phase 3 — capability expansion
- Mobile device workspace.
- Performance-test configuration and dashboards.
- Visual workflow builder and reusable components.
- Native desktop screenshot/input capabilities with OS permissions.
- Plugin management and richer report comparison.

## Phase 4 — hardening
- Signed Windows/macOS installers and update pipeline.
- Crash recovery and process supervision.
- Threat-model and permission review.
- Physical/virtual machine E2E tests on both operating systems.
- Accessibility, localization, diagnostics, and data-retention controls.

## Definition of done

Each integration has documented contracts, input validation tests, real upstream integration tests, timeout/cancellation coverage, secret redaction, and separate Windows/macOS validation results.

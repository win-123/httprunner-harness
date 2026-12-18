# HttpRunner Harness roadmap

## Product priority

The product is an AI Test Agent with the complete HttpRunner 5.0 capability set built in. HttpRunner is the core execution and automation capability, not an optional third-party extension. DeepSeek Harness provides the generic Agent/plugin foundation for future extensibility. Keploy and other recording/import tools are optional adapters and must not displace core HttpRunner delivery.

## Phase 1 — complete HttpRunner 5.0 capability integration (current priority)

- Maintain a version-pinned HttpRunner v5 capability inventory covering every upstream command family, protocol, testcase feature, plugin interface, report path, and supported platform.
- For every capability, implement a discoverable Agent/workbench entry point backed by the application-managed runtime; do not require users to install HttpRunner or invoke `hrp` themselves.
- Add deterministic real-engine fixtures and assertions for each capability, then run on Linux CI and supported Windows/macOS targets where applicable.
- Close the current concrete gaps in priority order: WebSocket, converters (Curl/HAR/Postman/Swagger/JMeter), report generation, pytest and Go/Python plugins, managed server/mcphost lifecycle, adb/iOS utilities, and device-backed UIXT.
- Preserve upstream CLI/MCP functionality through managed process lifecycles, argument arrays, cancellation, timeouts, and safe artifact handling.
- Keep the compatibility matrix evidence-based; do not mark a feature complete because a command is merely registered or a UI control exists.

## Phase 2 — AI Test Agent experience

- Ground testcase generation, execution, failure diagnosis, repair suggestions, and report explanation in the real HttpRunner runtime and structured results.
- Expose the core HttpRunner workflows through a coherent workbench and Agent tool surface.
- Support project import, environments, variables/secrets, testcase editing, execution timeline, logs, screenshots, and reports.
- Preserve user approval, permission, audit, and workspace boundaries.

## Phase 3 — generic Agent/plugin foundation

- Integrate the pinned DeepSeek Harness runtime and its documented plugin manager.
- Adapt the built-in HttpRunner capability to the Harness plugin contract without reducing its existing functionality.
- Add plugin discovery, enable/disable, lifecycle isolation, permissions, and MCP interoperability.
- Verify future plugins can be added without coupling them to HttpRunner or the desktop shell.

## Phase 4 — optional recording and ecosystem adapters

- Keep Keploy as one optional recording/import adapter.
- Define a versioned recording-import contract so other recording tools can be added independently.
- Validate conversion fidelity and warnings; never make a recorder a prerequisite for creating or running HttpRunner tests.

## Phase 5 — hardening and release

- Signed Windows/macOS installers and update pipeline.
- Crash recovery and process supervision.
- Threat-model and permission review.
- Physical/virtual machine E2E tests on supported operating systems.
- Accessibility, localization, diagnostics, and data-retention controls.

## Definition of done

HttpRunner 5.0 is complete only when every upstream capability has a documented user/Agent entry point, a reproducible acceptance fixture, and passing real-engine evidence on the applicable supported platforms. Agent/plugin integration, optional recorders, and packaging do not substitute for this gate.

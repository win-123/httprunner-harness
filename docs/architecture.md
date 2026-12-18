# HttpRunner Harness architecture

## Goals

HttpRunner Harness is a Windows/macOS desktop product and orchestration layer, not a replacement test runner. It combines a friendly visual workspace with the existing capabilities of HttpRunner and the agent/plugin foundation of DeepSeek Harness.

## High-level design

```text
+------------------------------------------------------------------+
| HttpRunner Harness desktop shell / workbench                     |
| projects | AI workspace | plugin center | workflow | run history |
+------------------------------------------------------------------+
                              |
+------------------------------------------------------------------+
| Generic agent foundation: DeepSeek Harness / Cordis              |
| agent loop | model adapters | sessions | plugin manager | tools  |
+------------------------------------------------------------------+
                              |
+------------------------------------------------------------------+
| Platform-owned policy and integration contracts                  |
| permissions | approvals | audit | lifecycle | secrets | artifacts|
+---------------------------+--------------------------------------+
                            |
       +--------------------+----------------------+
       |                    |                      |
+------v---------+  +-------v--------+   +---------v----------+
| HttpRunner     |  | Keploy         |   | Third-party        |
| core plugin    |  | recording and  |   | plugins / MCP      |
| API/UI/perf    |  | testcase import|   | GitHub, DB, browser|
+----------------+  +----------------+   +--------------------+
       |                    |                      |
       +--------------------+----------------------+
                            |
+------------------------------------------------------------------+
| Application-managed capability hosts and runtimes                |
| HttpRunner runtime | optional Keploy CLI | MCP | native OS APIs  |
+------------------------------------------------------------------+
```

The desktop product is the host and user experience, not the agent framework itself. The agent foundation owns generic agent execution and plugin loading. HttpRunner, Keploy, and future integrations are independent capabilities with explicit contracts. A plugin must not become a hard dependency of the desktop shell unless it is a required built-in capability.

## Plugin boundaries

- **Core foundation:** DeepSeek Harness / Cordis owns the generic agent loop, model adapters, sessions, plugin loading, and tool registration.
- **Host policy:** HttpRunner Harness owns desktop permissions, approval UX, audit policy, runtime installation policy, workspace boundaries, and secret storage integration.
- **Built-in plugins:** HttpRunner is a first-class built-in plugin. Keploy is an optional recording/import plugin. Neither owns the desktop shell or generic Agent runtime.
- **External tools:** use the Harness plugin manager for native plugins and MCP client for external MCP servers. Do not create a second competing plugin manager.
- **Isolation:** plugin lifecycle and failure must not prevent the desktop shell or unrelated plugins from starting.

## Integration milestones

1. Replace the current custom-only agent/workbench composition with the pinned DeepSeek Harness / Cordis runtime and documented plugin loader.
2. Adapt the existing HttpRunner runtime and engine service behind the Harness plugin contract without removing existing CLI/MCP capability.
3. Add plugin inventory, enable/disable, install/update/remove, health and permission UX through the upstream plugin manager.
4. Load Keploy as an optional plugin; convert recorded/API suite data into HttpRunner testcase files through a versioned adapter.
5. Validate independent plugin startup, failure isolation, lifecycle cleanup, and end-to-end execution.

Current implementation note: the repository already contains the HttpRunner runtime/workbench and a Keploy YAML converter package. The DeepSeek Harness/Cordis runtime and upstream plugin manager are not yet wired into the desktop startup path. Do not describe the product as a completed DeepSeek Harness integration until that acceptance gate passes.

## Agent foundation

Extend DeepSeek Harness through documented packages, plugin registrations, and supported extension points. Avoid maintaining a private fork of the agent loop unless a proven extension gap requires it. Pin the upstream revision used for each integration and record compatibility changes. DeepSeek Harness is in developer preview, so integration tests must guard against upstream breaking changes.

## HttpRunner integration

Treat `hrp` as an application-managed, independently versioned runtime. The HttpRunner Harness adapter is responsible for:
- installing and validating the signed application-managed runtime;
- starting and supervising supported CLI/MCP processes;
- discovering MCP tools and schemas rather than assuming a static tool inventory;
- translating tool calls and structured results;
- propagating cancellation and enforcing timeouts/output limits;
- recording safe invocation metadata, exit status, and artifacts.

Do not interpolate model-generated text into shell command strings. Use executable + argument arrays, controlled environment variables, and approved working directories.

## Desktop runtime

Expose platform-neutral contracts. Native implementations live behind OS-specific modules:
- Windows: UI Automation, controlled input injection, supported screen-capture APIs.
- macOS: Accessibility APIs, CoreGraphics, ScreenCaptureKit.

The runtime must report unavailable permissions clearly and must never bypass operating-system consent/security controls.

## Task, policy, and audit

Each tool invocation declares capability, risk level, input schema, timeout, cancellation behavior, and audit metadata. Destructive or privacy-sensitive actions require explicit approval. Users can inspect, pause, and cancel active tasks where the underlying operation supports cancellation.

## Security invariants

1. No tool receives broader filesystem or desktop access than necessary.
2. Model-generated content is untrusted input.
3. Permission checks occur at the execution boundary, not only in the UI.
4. Long-running operations use bounded timeouts and cancellation where supported.
5. Screenshots, recordings, request payloads, and logs may contain sensitive data.
6. Secrets belong in the OS credential store, not plaintext settings or logs.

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

The desktop product is the host and user experience, not the agent framework itself. The agent foundation owns generic agent execution and plugin loading. HttpRunner is the product's required, built-in core capability: the goal is an AI Test Agent that exposes the complete HttpRunner 5.0 feature set through managed runtime and Agent/workbench entry points. Keploy is only one optional recording/import adapter; it is not a product pillar, an execution engine, or a prerequisite. Other recording tools and Harness-compatible plugins may be added later, but must not delay HttpRunner 5.0 completion.

## Plugin boundaries

- **Core foundation:** DeepSeek Harness / Cordis owns the generic agent loop, model adapters, sessions, plugin loading, and tool registration.
- **Host policy:** HttpRunner Harness owns desktop permissions, approval UX, audit policy, runtime installation policy, workspace boundaries, and secret storage integration.
- **Core capability:** HttpRunner 5.0 is required and built in. Completing its feature coverage and real-engine acceptance is the current top-level delivery priority.
- **Optional adapters:** Keploy is one optional recording/import adapter. Other recorders may implement the same versioned adapter contract; none is required to use the product.
- **External tools:** use the Harness plugin manager for native plugins and MCP client for external MCP servers. Do not create a second competing plugin manager.
- **Isolation:** plugin lifecycle and failure must not prevent the desktop shell or unrelated plugins from starting.

## Delivery order

1. Complete the HttpRunner 5.0 capability inventory, managed runtime entry points, and real-engine acceptance. This is the current critical path.
2. Build the AI Test Agent experience on top of those verified capabilities: testcase generation, execution, diagnosis, repair suggestions, and report explanation.
3. Integrate the pinned DeepSeek Harness / Cordis runtime and documented plugin manager as the generic extension foundation.
4. Add optional recording adapters such as Keploy behind a versioned import contract; other recording tools must be equally pluggable.
5. Validate independent plugin startup, failure isolation, lifecycle cleanup, and end-to-end execution.

Current implementation note: the repository already contains the HttpRunner runtime/workbench and a Keploy YAML converter package. The DeepSeek Harness/Cordis runtime and upstream plugin manager are not yet wired into the desktop startup path. Do not describe the product as a completed DeepSeek Harness integration until that acceptance gate passes.

## Agent foundation

Extend DeepSeek Harness through documented packages, plugin registrations, and supported extension points. Avoid maintaining a private fork of the agent loop unless a proven extension gap requires it. Pin the upstream revision used for each integration and record compatibility changes. DeepSeek Harness is in developer preview, so integration tests must guard against upstream breaking changes.

## Agent runtime integration

The current upstream DeepSeek Harness Node.js floor is newer than the Node runtime embedded by this desktop host. Do not load it in-process or claim the Cordis adapter is a running Agent. The accepted runtime-host decision, process boundary, protocol spike, and merge gates are documented in [DeepSeek Harness runtime integration](./agent-runtime-integration.md).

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

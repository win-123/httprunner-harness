# DeepSeek Harness runtime integration decision

**Status:** Accepted for the next implementation phase; runtime integration is not yet implemented.
**Decision date:** 2026-12-19
**Scope:** Agent foundation only. HttpRunner remains the built-in test execution engine.

## Evidence and constraints

- The current desktop host is Electron 38 and the repository root supports Node.js >=20. The workbench is launched inside the Electron application's Node process.
- The current DeepSeek Harness source requires Node.js 24.22.3 or later in the 24.x line, or 26.13.1 or later. Its CLI package currently declares that engine range.
- DeepSeek Harness describes itself as a developer preview and explicitly warns that compatibility-breaking changes are expected.
- The upstream CLI package is a composition of many `@deepseek-ai/*` packages and bundles; it is not equivalent to adding a small Cordis library dependency to this workbench.
- The existing `createHttpRunnerCordisPlugin()` is only a registry adapter. It does not start DeepSeek Harness, mount a Cordis application, create an Agent loop/session, or provide the host approval UI.

Sources:
- DeepSeek Harness development prerequisites: https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/development.md
- DeepSeek Harness CLI package and declared Node engine: https://github.com/deepseek-ai/deepseek-harness/blob/master/apps/cli/package.json
- DeepSeek Harness project status and plugin architecture: https://github.com/deepseek-ai/deepseek-harness
- Cordis tool authoring contract: https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/cookbook/adding-a-tool.md

## Decision

Do not import the current DeepSeek Harness runtime into the Electron/workbench process and do not silently raise the whole product's Node requirement to satisfy it.

Integrate the Agent foundation as an **application-managed, version-pinned runtime host** with a process boundary. The desktop installer and first-launch initializer must own that runtime just as they own the HttpRunner runtime. The end user must not install Node.js, pnpm, HttpRunner, or invoke `hrp`/`dsh` commands.

## Protocol spike result: official TypeScript SDK selected

The first protocol comparison selects the upstream TypeScript SDK rather than ACP for the desktop Agent host:

- `@deepseek-ai/dsh-sdk-client` drives the complete runtime through stdio JSON-RPC and owns its child process.
- `DeepSeekHarness.run()` returns session identity, final response, finish reason, root events, and notifications; the lower-level client exposes subscriptions and protocol requests.
- Client-owned approval is an explicit opt-in: start the client, install `client.onRequest()`, and enable `approvalRequests: true`. The host answers `approval/request` with the one-shot outcomes `allowed-once`, `rejected`, or `cancelled`.
- The SDK also documents session restoration and bounded shutdown.
- ACP is a valid automation protocol, but its current documented surface intentionally omits some Harness-specific interaction and presentation features; use it only if a later interoperability requirement needs standard ACP.

The repository now contains `createHarnessApprovalRequestHandler()`, a tested fail-closed adapter from the SDK's `approval/request` callback to the desktop's approval callback. It passes session, tool, call ID, and reason to the host and only maps the literal `true` decision to `allowed-once`.

**Important SDK limitation:** the current TypeScript SDK documentation explicitly says there is no runtime cancellation request; closing the Harness ends the runtime process. The host must not present per-turn cancellation as implemented until a supported cancellation API is available. Session-level `close()` and process teardown remain supported.

The SDK client itself needs to run on a supported Node 24+ runtime. It therefore belongs in the managed Agent sidecar, not the Electron 38 process. The official SDK currently does not resolve an arbitrary bundled runtime automatically for TypeScript consumers; the product must pass an explicit `dshBin` and manage both the Node executable and Harness runtime payload.

Sources:
- TypeScript SDK client contract and limitations: https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/sdk/client/README.md
- SDK wire protocol and approval request fields: https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/sdk/protocol/README.md
- Harness runtime Node prerequisites: https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/development.md
- ACP automation protocol scope: https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/acp/acp/README.md

Do not invent a private Agent protocol by scraping CLI output or depending on undocumented internal modules. The desktop-to-sidecar control channel may be product-owned, but the sidecar-to-Harness channel must remain the official SDK protocol.

The existing Cordis adapter remains the HttpRunner plugin implementation. The host composition must supply:
1. a pinned upstream `defineTool` implementation and supported plugin-loading mechanism;
2. the managed HttpRunner executor bound to the active workspace;
3. a host-owned approval provider that can block, approve, or deny control-risk calls;
4. session identity, event streaming, cancellation, and bounded shutdown;
5. audit metadata and error translation across the process boundary.

## Why not an in-process dependency?

The Electron 38 host's embedded Node version does not satisfy the current upstream Node 24.22.3 floor. Loading upstream modules into that process would be an unsupported runtime combination. Updating Electron solely to match a rapidly changing developer-preview dependency would couple desktop security/ABI upgrades to Agent framework changes and still would not solve upstream API churn. A managed sidecar isolates this compatibility boundary and allows the Agent runtime to be upgraded independently.

## Runtime pinning policy

- Pin an exact DeepSeek Harness release/tag and its dependency lock; never install `latest` at first launch.
- Pin a supported Node 24 patch release (or a later explicitly accepted line) for the sidecar; verify its checksum/signature before execution.
- Keep the runtime manifest signed and use the existing application-managed runtime trust/installation path where practical.
- Record upstream version, Node version, platform/architecture, and plugin bundle version in diagnostics.
- Treat upstream breaking changes as a deliberate compatibility update with CI acceptance, not an automatic update.

## Implementation sequence

1. **Protocol spike (selected):** implement the Node 24+ sidecar using the official TypeScript SDK, explicit `dshBin`, stdio JSON-RPC, approval broker, session events, and bounded shutdown. Verify prompt/tool event flow on Windows and macOS. Do not claim per-turn cancellation until upstream exposes it; current SDK documents process/session close as the stop mechanism.
2. **Plugin bundle:** package the existing HttpRunner Cordis adapter as an upstream-loadable plugin/bundle using documented exports and dependency declarations.
3. **Host policy bridge:** connect the upstream approval service to the desktop approval UI. Denial must prevent executor invocation; approval must be bound to the exact tool call and session.
4. **Managed runtime:** add signed Node + pinned Harness payloads for Windows x64/ARM64 and macOS x64/ARM64, with first-launch install, repair, update, and cleanup.
5. **End-to-end acceptance:** exercise an actual Agent session that discovers HttpRunner tools, inspects a workspace testcase, requests approval, runs a real testcase, streams output, cancels a run, and persists session/audit state.
6. **Plugin extensibility:** prove a second independent plugin can be installed/disabled without modifying HttpRunner code or blocking desktop startup.

## Merge gates

The integration is not complete until all of the following pass:
- no system Node.js, HttpRunner, or CLI installation is required on a clean machine;
- the runtime version and package set are pinned and verifiable;
- the real upstream Agent loop calls the registered HttpRunner plugin;
- approval, cancellation, session events, and shutdown work end-to-end;
- Windows and macOS runtime smoke tests pass;
- failure of the Agent sidecar does not prevent the workbench or HttpRunner's non-Agent workflows from opening.

Until these gates pass, describe the current state accurately as a Cordis-compatible HttpRunner tool adapter, not a completed DeepSeek Harness integration.

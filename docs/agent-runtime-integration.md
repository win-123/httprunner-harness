# DeepSeek Harness runtime integration decision

**Status:** Sidecar protocol host implemented; live SDK runtime and HttpRunner plugin loading are not yet accepted.
**Decision date:** 2026-12-19
**Scope:** Agent foundation only. HttpRunner remains the built-in test execution engine.

## Evidence and constraints

- The desktop host is Electron 38 and the repository's primary Node support is >=20; the Agent runtime is isolated in its own managed Node sidecar.
- The current upstream Harness CLI declares Node.js `^24.22.3 || >=26.13.1`.
- The upstream project is a developer preview; compatibility-breaking changes remain possible.
- The existing `createHttpRunnerCordisPlugin()` is a Cordis registry adapter. It does not by itself start an Agent loop or load itself into a Harness profile.

## Pinned SDK baseline

The sidecar package now pins both `@deepseek-ai/dsh-sdk-client` and `@deepseek-ai/dsh` to **0.3.0-rc.4**. The matching upstream client source documents:
- `DeepSeekHarness` with `profile: "sdk"`, `cwd`, `dshHome`, provider/model, optional ordered `patches`, and `approvalRequests: true`;
- `harness.client.start()`, followed by `harness.client.onRequest(handler)`, followed by `harness.start()`;
- `harness.run(input, { sessionId, onNotification })` and bounded `harness.close()`;
- automatic same-version `@deepseek-ai/dsh` resolution when `dshBin` is omitted.

The exact upstream CLI version and Node engine are recorded in its package manifest. Do not use an unpinned `latest` dependency. The sidecar checks the managed Node version before loading the SDK.

## Sidecar boundary implemented

`apps/agent-sidecar/src/main.mjs` is a separate Node 24+ process entrypoint. It exposes a newline-delimited JSON-RPC host protocol:
- host → sidecar: `initialize`, `prompt`, `close`;
- sidecar → host: `runtime/state`, `session/notification`, and approval requests that the host must answer;
- stdout is reserved for protocol frames; diagnostics go to stderr;
- approval decisions fail closed: only `allowed-once` grants the requested single operation;
- runtime initialization failure is reported to the host and the SDK client is closed if it was created.

The sidecar is intentionally independent of Electron's embedded Node runtime. Its package manifest pins the upstream SDK and CLI pair. The host-to-sidecar protocol is product-owned; the sidecar-to-Harness protocol remains the official SDK JSON-RPC transport.

## Remaining integration gates

1. Load the HttpRunner Cordis adapter as an upstream-supported profile patch/plugin bundle. This is not yet wired into the sidecar's SDK profile.
2. Connect the sidecar host protocol to the workbench service lifecycle and desktop approval UI.
3. Install and verify the managed Node 24+ runtime plus the pinned Harness package payload for Windows x64/ARM64 and macOS x64/ARM64.
4. Run real end-to-end Agent prompts and HttpRunner tool invocations on Windows and macOS.
5. Persist sessions and audit events; expose the lack of per-turn cancellation accurately. Current SDK has no runtime cancellation request; closing the Harness terminates the runtime process.

Until those gates pass, the application must not claim that the DeepSeek Harness Agent is fully integrated or that HttpRunner tools are available inside its live Agent profile.

## Sources

- SDK client contract and API: https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/sdk/client/README.md
- SDK client options and Node launch boundary: https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/sdk/client/src/types.ts
- Upstream CLI package version and Node engine: https://github.com/deepseek-ai/deepseek-harness/blob/master/apps/cli/package.json
- SDK wire protocol: https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/sdk/protocol/README.md

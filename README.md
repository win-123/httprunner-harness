# HttpRunner Harness — AI Desktop OS

A cross-platform AI desktop workspace for Windows and macOS, with a local web workbench.

HttpRunner Harness preserves HttpRunner's existing automation capabilities and adds a visual control surface. It does not replace HttpRunner as the execution engine.

## Product principles

- Preserve HttpRunner API testing, browser automation, mobile UI automation, performance testing, CLI workflows, testcase formats, reports, and plugin extensibility.
- Keep HttpRunner as the built-in API automation plugin and execution engine; integrate through supported CLI and MCP interfaces.
- Keep Keploy as an optional traffic-recording/import plugin that converts supported recorded API suites into HttpRunner testcase files.
- Use the DeepSeek Harness / Cordis plugin manager as the generic extension foundation; do not build a competing plugin manager.
- Use DeepSeek Harness / Cordis as the agent and plugin foundation.
- Make common tasks discoverable through a visual workspace, testcase editor, workflow builder, live run monitor, screenshots, and reports.
- Keep Windows/macOS native automation behind a permission-gated, platform-neutral contract.

## Current development build

A development release is now published for all four desktop targets. The latest verified release (development build 411, 2026-12-15) contains:

- Windows x64 installer (NSIS)
- Windows ARM64 installer (NSIS)
- macOS universal installer (DMG) and ZIP
- Four matching HttpRunner runtime binaries and a signed runtime manifest

[Download the latest HttpRunner Harness development release](https://github.com/win-123/httprunner-harness/releases/tag/httprunner-dev-49470940034-1).

The release pipeline successfully ran source checks and tests, built the four platform runtimes, generated and verified the signed runtime manifest and hashes, packaged both Windows architectures and the macOS universal app, and verified the published release assets.

**Architecture compatibility:** the current desktop installer matrix is Windows x64/ARM64 and macOS universal (x64/ARM64). Windows x86 (32-bit/ia32) is not a supported build target in the current configuration; do not use the x64 installer on a 32-bit Windows system. This is an explicit compatibility limitation, not verified 32-bit support.\n\n**Development-build limitations:** desktop installers are not code-signed with a production publisher certificate. Windows SmartScreen or macOS Gatekeeper may therefore display security warnings. This is a development build, not a production-certified release. The runtime manifest is signed with a per-build Ed25519 key whose public trust anchor is embedded in that build; it is not the long-lived production signing-key setup.

## Local web workbench

Requirements: Node.js 20+ and npm 10+.

From a checkout of this repository:

```bash
npm ci
npm run workbench
```

Then open http://127.0.0.1:4317 in a browser. The server binds to localhost by default. For secure access from another computer, use the [web workbench deployment guide](docs/web-deployment.md); the service intentionally remains bound to localhost and should be accessed through an SSH tunnel. Reverse-proxy exposure is not currently supported by the localhost-only request guard.

## Implemented and verified foundations

The Node.js workbench, application-managed HttpRunner runtime manager, engine service, and UIXT MCP adapter are implemented. Automated verification covers:

- real upstream MCP `initialize`, `tools/list`, and managed shutdown over stdio on Windows and macOS;
- real HttpRunner CLI execution and workflow integration on Linux, plus native CLI/MCP integration on Windows and macOS;
- native CLI builds for Windows x64/ARM64 and macOS x64/ARM64;
- runtime lifecycle, device-state guards, audit records, and explicit high-risk confirmation paths;
- signed runtime manifest validation, artifact hashes, and desktop installer architecture verification.

**Still required before production release:** configure a stable production Ed25519 trust anchor and matching signing secret, configure Windows/macOS code-signing certificates and notarization as applicable, and complete physical-device acceptance for device-dependent UIXT operations. For a zero-downtime signing-key rotation, first add the new public key alongside the old key and distribute installers that trust both; keep signing with the old private key until those installers are deployed, then switch the signing secret. Retain both public keys until the supported installed base has migrated. See the [runtime signing and key rotation runbook](docs/runtime-signing.md).

**Hardware validation remains separate:** UIXT device actions require a connected Android/iOS device and applicable OS permissions. Passing MCP tool discovery does not prove that a physical device is connected or that every upstream capability is exposed in the workbench.

## Plugin architecture and Keploy

The intended product architecture is a general AI desktop workspace built on DeepSeek Harness / Cordis, with HttpRunner as a built-in core capability and Keploy as an optional recording/import capability. Other Harness plugins and MCP servers can be connected without coupling them to HttpRunner.

The Keploy importer supports versioned native HTTP recordings (`kind: Http`) and Keploy API Test Suite YAML, emitting HttpRunner v5 testcase YAML. It filters recorded noise fields and omits credential-bearing and transport-managed headers. Dependency mocks and gRPC recordings are not imported. The pinned HttpRunner real-engine workflow now executes a generated native-recording testcase; live Keploy CLI capture and desktop record/stop controls remain future work. See [Keploy integration scope and acceptance](docs/keploy-integration.md).

**Integration status:** the current desktop startup path is still the custom Electron/workbench composition. The DeepSeek Harness / Cordis runtime and upstream plugin manager have not yet been wired into desktop startup. The migration plan and acceptance gates are documented in [architecture](docs/architecture.md); this is not yet a completed DeepSeek Harness integration.

## Upstream projects

| Project | Role | License |
|---|---|---|
| [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) | Agent runtime, sessions, models, plugin architecture, desktop/web host | MIT |
| [HttpRunner](https://github.com/httprunner/httprunner) | API, browser, mobile UI, and performance automation | Apache-2.0 |

See [NOTICE.md](NOTICE.md) for attribution and redistribution notes.

## Layout

```text
apps/                       Desktop shell and workbench application
docs/                       Architecture, UX, compatibility, roadmap
packages/contracts/         Shared platform-neutral TypeScript contracts
plugins/httprunner/         HttpRunner integration boundary
native/desktop-runtime/     Windows/macOS native runtime boundary
scripts/                    Repository checks
.github/workflows/          CI
```

## Development checks

```bash
npm test
npm run check
```

See [docs/manual-acceptance.md](docs/manual-acceptance.md) for the required real-machine installation and runtime acceptance checklist. Also see [docs/architecture.md](docs/architecture.md), [docs/product-ux.md](docs/product-ux.md), and [docs/httprunner-compatibility.md](docs/httprunner-compatibility.md).

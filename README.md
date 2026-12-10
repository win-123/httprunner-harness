# HttpRunner Harness — AI Desktop OS

A cross-platform AI desktop workspace for Windows and macOS.

HttpRunner Harness preserves HttpRunner's existing automation capabilities and adds a more approachable visual experience. The UI is an additional control surface, not a replacement execution engine.

## Product principles

- Preserve HttpRunner API testing, browser automation, mobile UI automation, performance testing, CLI workflows, testcase formats, reports, and plugin extensibility.
- Keep HttpRunner as the execution engine; integrate through supported CLI and MCP interfaces.
- Use DeepSeek Harness / Cordis as the agent and plugin foundation.
- Make common tasks discoverable through a visual workspace, testcase editor, workflow builder, live run monitor, screenshots, and reports.
- Keep Windows/macOS native automation behind a permission-gated, platform-neutral contract.

## Current status

The Node.js workbench, application-managed HttpRunner runtime manager, engine service, and UIXT MCP adapter are implemented. Automated verification currently covers:

- real upstream MCP `initialize`, `tools/list`, and managed shutdown over stdio on Windows and macOS;
- real HttpRunner CLI execution and workflow integration on Linux, plus native CLI/MCP integration on Windows and macOS;
- native CLI builds for Windows x64/ARM64 and macOS x64/ARM64;
- runtime lifecycle, device-state guards, audit records, and explicit high-risk confirmation paths.

**Not yet release-ready:** the signed runtime release has not been published and production desktop installers have not been generated. The desktop packaging workflow currently validates source and tests, then skips installer creation until the repository variable `HTTPRUNNER_RUNTIME_MANIFEST_PUBLIC_KEY` contains an Ed25519 public-key PEM (or a JSON array of up to four PEM strings during key rotation). The runtime release workflow also requires `HTTPRUNNER_MANIFEST_PRIVATE_KEY` to match one key in that trusted set. For a zero-downtime rotation, first add the new public key alongside the old key and build/distribute desktop installers; keep signing with the old private key until those installers are deployed, then switch the signing secret to the new private key. Retain both public keys until the supported installed base has migrated, then remove the old key in a later installer release. Configure trust anchors before attempting a production installer release. See the [runtime signing and key rotation runbook](docs/runtime-signing.md) for the operational steps.

**Not yet hardware-validated:** device-dependent UIXT actions require a connected Android/iOS device and applicable OS permissions. Passing MCP tool discovery does not mean a physical device is connected or that every upstream capability is exposed in the workbench.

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

## Development

Requirements: Node.js 20+ and npm 10+.

```bash
npm test
npm run check
```

See [docs/architecture.md](docs/architecture.md), [docs/product-ux.md](docs/product-ux.md), and [docs/httprunner-compatibility.md](docs/httprunner-compatibility.md).

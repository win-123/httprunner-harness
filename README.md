# httprunner-harness — AI Test Agent

A cross-platform AI test Agent project targeting Windows and macOS.

httprunner-harness preserves HttpRunner's existing automation capabilities and adds a more approachable visual experience. The UI is an additional control surface, not a replacement execution engine.

## Product principles

- Preserve HttpRunner API testing, browser automation, mobile UI automation, performance testing, CLI workflows, testcase formats, reports, and plugin extensibility.
- Integrate HttpRunner 5.0 as an application-managed Go runtime; users must not install Python, Go, Node.js, or HttpRunner globally.
- Keep the agent/plugin foundation extensible for DeepSeek Harness-compatible integrations.
- Make common tasks discoverable through a visual workspace, testcase editor, live run monitor, and reports.
- Keep Windows/macOS native automation behind a permission-gated, platform-neutral contract.

## Current status (2026-12-31)

The repository includes a localhost-only HttpRunner Workbench and an Electron desktop shell. The Workbench supports YAML/JSON testcase discovery and API execution, live stdout/stderr streaming, cancellation, environment profiles, run options, HTTP proxy configuration, HAR preview/filter/select/convert, workspace-scoped MCP JSON config selection, and an initial bounded `hrp boom` load-test workflow (concurrency, spawn rate, duration or loop count, optional rate limiting and Prometheus Pushgateway). The application resolves an app-managed HttpRunner Go binary and validates its manifest and SHA-256 checksum; it does not silently fall back to a globally installed `hrp`.

The managed MCP integration now starts the pinned HttpRunner MCP server over stdio, performs the JSON-RPC initialization handshake, discovers paginated tools and their schemas, invokes selected tools, renders validated PNG/JPEG/WebP image results, and requires explicit confirmation for destructive app operations. MCP children are stopped during Workbench and Electron shutdown. Implementation and CI evidence: [PR #11](https://github.com/win-123/httprunner-harness/pull/11), [PR #12](https://github.com/win-123/httprunner-harness/pull/12), [PR #13](https://github.com/win-123/httprunner-harness/pull/13), [PR #14](https://github.com/win-123/httprunner-harness/pull/14).

GitHub Actions has built the pinned runtime for macOS Apple Silicon, macOS Intel, Windows x64, and Linux x64. The lifecycle workflow [52902218001](https://github.com/win-123/httprunner-harness/actions/runs/52902218001) passed source validation, all four platform runtime builds, and runtime artifact verification. Desktop packaging builds are also configured in CI.

**Not yet fully accepted:** physical/virtual Windows and macOS runtime execution on those hosts; MCP end-to-end operation with real target devices on Windows/macOS; complete browser/mobile workflows; full performance/load-test E2E and reporting across Windows/macOS; representative real-project report/artifact acceptance; and full HttpRunner v5 compatibility across all supported formats and optional dependencies. The initial load-test UI is implemented but is not yet production-accepted. The pinned upstream input is a v5 source snapshot, not a published v5.0 release.

## Upstream projects

| Project | Role | License |
|---|---|---|
| [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) | Agent runtime, sessions, models, plugin architecture, desktop/web host | MIT |
| [HttpRunner](https://github.com/httprunner/httprunner) | API, browser, mobile UI, and performance automation | Apache-2.0 |

See [NOTICE.md](NOTICE.md) for attribution and redistribution notes.

## HttpRunner runtime build

`runtime.lock.json` pins an immutable HttpRunner v5 source commit. The GitHub Actions workflow `.github/workflows/build-httprunner-runtime.yml` cross-compiles `hrp` for macOS Apple Silicon, macOS Intel, Windows x64, and Linux x64, then publishes workflow artifacts for packaging and smoke validation. These artifacts are build outputs, not committed binaries. The desktop packaging pipeline places each binary at `resources/runtime/<process.platform>-<process.arch>/hrp` (Windows uses `hrp.exe`). The application resolves only this bundled path; `HRP_BIN` is an explicit development override. Before execution, it validates `runtime.json`, the pinned source commit, target OS/architecture, and the binary SHA-256 in `SHA256SUMS`.

## Layout

```text
apps/workbench/             Local HttpRunner execution workbench
apps/desktop/               Electron desktop shell
docs/                       Architecture, UX, compatibility, roadmap
packages/contracts/         Shared platform-neutral TypeScript contracts
plugins/httprunner/         HttpRunner integration boundary
native/desktop-runtime/     Windows/macOS native runtime boundary
scripts/                    Repository checks and real HttpRunner smoke tests
.github/workflows/          CI
```

## Development

Development tooling: Node.js 20+ and npm 10+. End users do not need Node.js; packaged builds must include the application runtime and HttpRunner binaries.

```bash
npm test
npm run check
```

See [docs/architecture.md](docs/architecture.md), [docs/product-ux.md](docs/product-ux.md), and [docs/httprunner-compatibility.md](docs/httprunner-compatibility.md).

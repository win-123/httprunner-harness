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

The repository includes a localhost-only HttpRunner Workbench and an Electron desktop shell. The Workbench supports YAML/JSON testcase discovery and execution, live stdout/stderr streaming, cancellation, environment profiles, run options, HTTP proxy configuration, HAR preview/filter/select/convert, native HttpRunner Postman Collection and cURL-to-YAML/JSON conversion, and bidirectional conversion of existing HttpRunner YAML/JSON testcases, and workspace-scoped MCP JSON config selection. The application resolves an app-managed HttpRunner Go binary and validates its manifest and SHA-256 checksum; it does not silently fall back to a globally installed `hrp`.

The managed MCP integration now starts the pinned HttpRunner MCP server over stdio, performs the JSON-RPC initialization handshake, discovers paginated tools and their schemas, invokes selected tools, renders validated PNG/JPEG/WebP image results, and requires explicit confirmation for destructive app operations. MCP children are stopped during Workbench and Electron shutdown. Implementation and CI evidence: [PR #11](https://github.com/win-123/httprunner-harness/pull/11), [PR #12](https://github.com/win-123/httprunner-harness/pull/12), [PR #13](https://github.com/win-123/httprunner-harness/pull/13), [PR #14](https://github.com/win-123/httprunner-harness/pull/14).

The pinned HttpRunner Go runtime has passed native Workbench/API execution on Windows x64, macOS Intel, macOS Apple Silicon, and Linux x64. The four-platform suite covers YAML/JSON execution, HAR conversion, variables, environment profiles, run options, proxy forwarding, and report/MCP checks. Postman Collection-to-YAML and cURL-to-JSON conversion, including execution of generated cases, also passed on all four native hosts in [workflow #195](https://github.com/win-123/httprunner-harness/actions/runs/52921108695) and was merged in [PR #28](https://github.com/win-123/httprunner-harness/pull/28). Desktop packaging builds are configured in CI, but successful packaging is not the same as full interactive desktop acceptance.

**Still not fully accepted:** visual/interactive Electron desktop behavior on Windows/macOS; MCP workflows with real target devices; complete browser and mobile automation (including the compatible Browser Agent dependency); full load/performance workflows; representative real-project and long-running report acceptance; broad optional-dependency and testcase-format compatibility. The pinned upstream input is a v5 source snapshot, not a published v5.0 release. See [the compatibility matrix](docs/httprunner-compatibility.md) for evidence and remaining gaps.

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

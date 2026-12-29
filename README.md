# httprunner-harness — AI Test Agent

A cross-platform AI test Agent project targeting Windows and macOS.

httprunner-harness preserves HttpRunner's existing automation capabilities and adds a more approachable visual experience. The UI is an additional control surface, not a replacement execution engine.

## Product principles

- Preserve HttpRunner API testing, browser automation, mobile UI automation, performance testing, CLI workflows, testcase formats, reports, and plugin extensibility.
- Integrate HttpRunner 5.0 as an application-managed Go runtime; users must not install Python, Go, Node.js, or HttpRunner globally.
- Keep the agent/plugin foundation extensible for DeepSeek Harness-compatible integrations.
- Make common tasks discoverable through a visual workspace, testcase editor, workflow builder, live run monitor, screenshots, and reports.
- Keep Windows/macOS native automation behind a permission-gated, platform-neutral contract.

## Current status

The repository now contains a local HttpRunner Workbench prototype: a localhost-only service, YAML/JSON testcase discovery, controlled `hrp run` invocation, live stdout/stderr streaming, cancellation, and bundled-runtime integrity checks. CI builds the pinned Go runtime for four targets. A real desktop shell/installer that embeds these runtime artifacts is not present yet; native OS automation, HAR pre-conversion selection, MCP UI integration, and full cross-platform acceptance remain open.

## Upstream projects

| Project | Role | License |
|---|---|---|
| [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) | Agent runtime, sessions, models, plugin architecture, desktop/web host | MIT |
| [HttpRunner](https://github.com/httprunner/httprunner) | API, browser, mobile UI, and performance automation | Apache-2.0 |

See [NOTICE.md](NOTICE.md) for attribution and redistribution notes.

## HttpRunner runtime build

`runtime.lock.json` pins an immutable official HttpRunner v5 source commit. The GitHub Actions workflow `.github/workflows/build-httprunner-runtime.yml` cross-compiles `hrp` for macOS Apple Silicon, macOS Intel, Windows x64, and Linux x64, then publishes short-lived workflow artifacts for packaging and smoke validation. These artifacts are build outputs, not committed binaries. The desktop packaging pipeline must place each binary at `resources/runtime/<process.platform>-<process.arch>/hrp` (Windows uses `hrp.exe`). The application resolves only this bundled path; `HRP_BIN` is an explicit development override. Before execution, it validates `runtime.json`, the pinned source commit, target OS/architecture, and the binary SHA-256 in `SHA256SUMS`. The verify job checks the file format of every cross-compiled binary and publishes a `httprunner-runtime-resources` artifact already arranged as `runtime/<platform>-<arch>/hrp` (Windows uses `hrp.exe`), ready to copy into the desktop app's resources directory.

## Layout

```text
apps/workbench/             Local HttpRunner execution workbench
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

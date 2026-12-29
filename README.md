# httprunner-harness — AI Desktop OS

A cross-platform AI desktop workspace for Windows and macOS.

httprunner-harness preserves HttpRunner's existing automation capabilities and adds a more approachable visual experience. The UI is an additional control surface, not a replacement execution engine.

## Product principles

- Preserve HttpRunner API testing, browser automation, mobile UI automation, performance testing, CLI workflows, testcase formats, reports, and plugin extensibility.
- Integrate HttpRunner 5.0 as an application-managed Go runtime; users must not install Python, Go, Node.js, or HttpRunner globally.
- Use DeepSeek Harness / Cordis as the agent and plugin foundation.
- Make common tasks discoverable through a visual workspace, testcase editor, workflow builder, live run monitor, screenshots, and reports.
- Keep Windows/macOS native automation behind a permission-gated, platform-neutral contract.

## Current status

This repository is an evolving httprunner-harness engineering workspace. It defines project structure, architecture, compatibility requirements, and shared TypeScript contracts. It is not yet a runnable desktop product and does not claim that native automation or the HttpRunner adapter is implemented.

## Upstream projects

| Project | Role | License |
|---|---|---|
| [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) | Agent runtime, sessions, models, plugin architecture, desktop/web host | MIT |
| [HttpRunner](https://github.com/httprunner/httprunner) | API, browser, mobile UI, and performance automation | Apache-2.0 |

See [NOTICE.md](NOTICE.md) for attribution and redistribution notes.

## HttpRunner runtime build

`runtime.lock.json` pins an immutable official HttpRunner v5 source commit. The GitHub Actions workflow `.github/workflows/build-httprunner-runtime.yml` cross-compiles `hrp` for macOS Apple Silicon, macOS Intel, Windows x64, and Linux x64, then publishes short-lived workflow artifacts for packaging and smoke validation. These artifacts are build outputs, not committed binaries. The desktop packaging pipeline must place each binary at `resources/runtime/<process.platform>-<process.arch>/hrp` (Windows uses `hrp.exe`). The application resolves only this bundled path; `HRP_BIN` is an explicit development override. Before execution, it validates `runtime.json`, the pinned source commit, target OS/architecture, and the binary SHA-256 in `SHA256SUMS`. The verify job checks the file format of every cross-compiled binary and publishes a combined `httprunner-runtime-all-platforms` artifact.

## Layout

```text
apps/                       Application entry points (planned)
docs/                       Architecture, UX, compatibility, roadmap
packages/contracts/         Shared platform-neutral TypeScript contracts
plugins/httprunner/         HttpRunner integration boundary
native/desktop-runtime/     Windows/macOS native runtime boundary
scripts/                    Repository checks
.github/workflows/          CI
```

## Development

Development tooling: Node.js 20+ and npm 10+. End users do not need Node.js; packaged builds must include the application runtime and HttpRunner binaries.

```bash
npm test
npm run check
```

See [docs/architecture.md](docs/architecture.md), [docs/product-ux.md](docs/product-ux.md), and [docs/httprunner-compatibility.md](docs/httprunner-compatibility.md).

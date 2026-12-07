# HttpRunner Harness

A cross-platform desktop workspace for Windows and macOS.

HttpRunner Harness is designed so end users can install the application and use its testing and automation capabilities without separately installing Python, HttpRunner, or an HttpRunner CLI. The application manages its own pinned HttpRunner runtime, including download, signature verification, integrity checks, installation, updates, and rollback. The bundled runtime is an internal implementation detail, not a user prerequisite.

## Product principles

- Integrate HttpRunner capabilities into the application experience: API testing, browser automation, mobile UI automation, performance testing, testcase formats, reports, and plugin extensibility.
- Do not require end users or teammates to install or maintain Python, HttpRunner, or a standalone CLI.
- Keep the managed HttpRunner runtime application-private and verify signed runtime manifests and binary SHA-256 digests before installation or execution.
- Expose common workflows through the visual workspace, testcase editor, workflow builder, live run monitor, screenshots, logs, and reports.
- Keep Windows/macOS native automation behind a permission-gated, platform-neutral contract.
- Keep developer tooling separate from end-user prerequisites: Node.js and npm are used for repository development and CI, not required as a separately installed end-user runtime.

## Current status

The repository contains a workbench, an application-managed runtime manager, and a shared execution-service foundation. The four-platform HttpRunner cross-build has been verified in CI on an earlier commit. Signed runtime publication, trusted-key configuration, desktop installer generation, clean-machine installation, UIXT MCP lifecycle integration, and complete capability-parity validation remain outstanding. Do not treat source tests or cross-compilation alone as proof of a shippable installer.

## Upstream projects

| Project | Role | License |
|---|---|---|
| [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) | Agent runtime, sessions, models, plugin architecture, desktop/web host | MIT |
| [HttpRunner](https://github.com/httprunner/httprunner) | API, browser, mobile UI, and performance automation engine | Apache-2.0 |

See [NOTICE.md](NOTICE.md) for attribution and redistribution notes.

## Layout

```text
apps/                       Application entry points
docs/                       Architecture, UX, compatibility, roadmap
packages/contracts/         Shared platform-neutral TypeScript contracts
packages/httprunner-runtime/ Application-managed HttpRunner runtime
plugins/httprunner/         HttpRunner integration boundary
native/desktop-runtime/     Windows/macOS native runtime boundary
scripts/                    Build, signing, and repository checks
.github/workflows/          CI and release workflows
```

## Development

Requirements for repository development: Node.js 20+ and npm 10+.

```bash
npm install
npm test
npm run check
```

End users do not need these development tools. See [docs/architecture.md](docs/architecture.md), [docs/engine-integration.md](docs/engine-integration.md), [docs/runtime-release.md](docs/runtime-release.md), and [docs/httprunner-compatibility.md](docs/httprunner-compatibility.md).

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

This ZIP is the initial HttpRunner Harness engineering scaffold. It defines project structure, architecture, compatibility requirements, and shared TypeScript contracts. It is not yet a runnable desktop product and does not claim that native automation or the HttpRunner adapter is implemented.

## Upstream projects

| Project | Role | License |
|---|---|---|
| [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) | Agent runtime, sessions, models, plugin architecture, desktop/web host | MIT |
| [HttpRunner](https://github.com/httprunner/httprunner) | API, browser, mobile UI, and performance automation | Apache-2.0 |

See [NOTICE.md](NOTICE.md) for attribution and redistribution notes.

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

Requirements: Node.js 20+ and npm 10+.

```bash
npm test
npm run check
```

See [docs/architecture.md](docs/architecture.md), [docs/product-ux.md](docs/product-ux.md), and [docs/httprunner-compatibility.md](docs/httprunner-compatibility.md).

# Phase 1 — Local HttpRunner Workbench

## What is implemented

- A zero-dependency Node.js local service.
- Localhost-only binding (`127.0.0.1`).
- Runtime check for the configured `hrp` executable.
- Workspace scan for YAML/YML/JSON testcase files.
- Controlled `hrp run` invocation using `spawn()` with `shell: false` and an argument array.
- Optional HTML report, saved summary, continue-on-failure, and HTTP-stat flags.
- Live stdout/stderr stream to the UI via Server-Sent Events.
- Single active run, cancellation request, bounded request payload, and path traversal checks.
- A responsive Chinese-language workbench page.

## Run locally

```bash
# From the repository root
npm install
npm run workbench

# Or set a project directory explicitly
httprunner-harness_WORKSPACE=/path/to/your/httprunner-project npm run workbench
```

Open http://127.0.0.1:4317.

For development only, `HRP_BIN` may explicitly point to a local executable. Packaged builds resolve the platform/architecture-specific HttpRunner binary from application resources and must not fall back to a globally installed `hrp`.

## Important scope

This phase runs existing API YAML/JSON testcases through the supported `hrp run` command. It does not yet implement a full testcase editor, browser visual inspector, mobile device panel, MCP client, or native Windows/macOS input automation. Those require their own integration and OS-level tests.

## Safety notes

The server binds only to loopback. It rejects non-local Host/Origin requests, resolves testcase paths under the configured workspace, and never invokes a shell. Only testcase file paths and a fixed allowlist of boolean flags are accepted from the UI.

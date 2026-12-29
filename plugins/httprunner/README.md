# httprunner-harness HttpRunner plugin

This package is the integration boundary between httprunner-harness and the application-managed HttpRunner 5.0 Go runtime. Bundle and supervise the official HttpRunner 5.0 Go executable inside the application runtime. Do not require a system-wide Go, Python, or hrp installation, and do not reimplement the HttpRunner execution engine.

## Required behavior

1. Locate and validate the configured `hrp` executable and report its version.
2. Supervise supported CLI/MCP processes.
3. Discover MCP tools and JSON schemas dynamically.
4. Preserve CLI workflows, testcase formats, plugins, and report artifacts.
5. Validate tool arguments against schemas and httprunner-harness policy.
6. Stream progress/results and propagate cancellation where supported.
7. Capture exit status and safe diagnostics.

## Security

- Never interpolate model text into a shell command.
- Spawn with executable + argument array and controlled environment.
- Restrict working directories to approved project roots.
- Apply per-tool timeout and output-size limits.
- Redact credentials, authorization headers, and sensitive payloads.
- Require approval for state-changing/destructive actions.

## Pinned source

The runtime build workflow compiles the official HttpRunner v5 Go CLI from the immutable source commit recorded in `runtime.lock.json`. It deliberately does not download or relabel the older v4.3.6 release assets.

## Status

Design specification only. No executable adapter is implemented in this scaffold.

Upstream: https://github.com/httprunner/httprunner  
License: Apache-2.0

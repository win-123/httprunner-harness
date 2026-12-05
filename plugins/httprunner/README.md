# AIDOS HttpRunner plugin

This package is the integration boundary between AIDOS and the external HttpRunner v5 runtime. Use the supported `hrp` CLI and MCP server; do not copy or reimplement the HttpRunner execution engine.

## Required behavior

1. Locate and validate the configured `hrp` executable and report its version.
2. Supervise supported CLI/MCP processes.
3. Discover MCP tools and JSON schemas dynamically.
4. Preserve CLI workflows, testcase formats, plugins, and report artifacts.
5. Validate tool arguments against schemas and AIDOS policy.
6. Stream progress/results and propagate cancellation where supported.
7. Capture exit status and safe diagnostics.

## Security

- Never interpolate model text into a shell command.
- Spawn with executable + argument array and controlled environment.
- Restrict working directories to approved project roots.
- Apply per-tool timeout and output-size limits.
- Redact credentials, authorization headers, and sensitive payloads.
- Require approval for state-changing/destructive actions.

## Status

Design specification only. No executable adapter is implemented in this scaffold.

Upstream: https://github.com/httprunner/httprunner  
License: Apache-2.0

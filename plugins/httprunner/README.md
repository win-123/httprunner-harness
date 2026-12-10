# HttpRunner integration plugin

This package defines the integration boundary between HttpRunner Harness and the application-managed HttpRunner runtime. It must not require end users to install or configure a separate `hrp`, Go, or Python environment.

## Runtime ownership

- The desktop application owns runtime discovery, download, integrity verification, installation, upgrades, process startup, and shutdown.
- The engine service is the only application layer that starts HttpRunner CLI processes.
- Commands are passed as an executable plus an argument array; shell interpolation is prohibited.
- The working directory is restricted to the selected project workspace.
- Runtime availability and version are reported through the runtime manager, not inferred from the user's PATH.

## Integration contract

1. Expose supported HttpRunner CLI capabilities through the engine service.
2. Keep one-shot commands separate from long-running managed services.
3. Preserve stdout/stderr events, exit status, cancellation, timeout, and generated artifacts.
4. Normalize native summaries and structured logs without discarding original payloads.
5. Discover MCP tools and schemas only after the upstream transport and lifecycle have been verified.
6. Keep UI automation/MCP integration distinct from the full HttpRunner CLI capability surface.

## Security

- Never interpolate testcase content or model text into shell commands.
- Spawn with an argument array and controlled environment.
- Restrict file access to the selected workspace and approved report directories.
- Apply command timeouts and output/request-size limits.
- Redact credentials and authorization material from logs and reports.
- Require explicit approval for destructive or state-changing operations.

## Status

The application-managed CLI runtime and the engine-service integration are implemented. The MCP adapter now supports:

- stdio process startup and MCP initialization/handshake;
- upstream tool discovery with input-schema validation and dynamic `tools/list_changed` reconciliation;
- managed tool calls, request timeouts, process-exit handling, restart policy, and explicit shutdown;
- cleanup of failed starts and protection against stop/restart races.

The adapter's managed lifecycle and real upstream `initialize` / `tools/list` / shutdown path are covered by automated tests. The pinned upstream MCP server has also been exercised over real stdio on Windows and macOS; the native HttpRunner CLI integration is exercised on Linux as well.

**Not yet hardware-validated:** device-dependent UI actions (for example tapping, swiping, app launch, and screenshots) are not executed in CI because they require a configured device. Tool discovery does not imply that a physical device is connected or ready.

This integration contract does not claim that every upstream UIXT capability is exposed in the workbench UI. User-facing MCP configuration, device availability, and explicit approval boundaries for destructive or state-changing actions remain separate product-level acceptance items.

Upstream: https://github.com/httprunner/httprunner  
License: Apache-2.0

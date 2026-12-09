# UIXT execution security policy

HttpRunner Harness applies the UIXT policy in the Workbench server. The browser display is informational; the server repeats every policy decision before invoking MCP.

## Configuration

Set `HTTPRUNNER_HARNESS_UIXT_POLICY` to a JSON object before starting the Workbench process. The default policy blocks no named tools, requires explicit confirmation for every high-risk tool, requires current device state for device-bound tools, and limits serialized tool arguments to 32 KiB.

Example:

```json
{
  "blockedTools": ["factory_reset_device", "delete_all_data"],
  "riskOverrides": {
    "take_screenshot": "normal",
    "custom_admin_action": "high"
  },
  "confirmationRequired": ["normal"],
  "requireFreshDeviceState": true,
  "maxArgumentBytes": 32768
}
```

- `blockedTools`: exact tool names that the server refuses with HTTP 403.
- `riskOverrides`: exact tool-name risk overrides. Overrides can only raise the classifier's risk; they cannot downgrade a tool.
- `confirmationRequired`: additional risk levels requiring explicit confirmation. `high` is always required and cannot be disabled.
- Device-bound tools always require a fresh scan from the current MCP process and a selected device. This safety check cannot be disabled by configuration.
- `maxArgumentBytes`: serialized argument limit, clamped between 1 KiB and 256 KiB; defaults to 32 KiB.

Invalid JSON prevents the server from starting rather than silently weakening the policy.

## Server enforcement

The server validates the tool definition, block list, risk level, argument size, confirmation, MCP readiness, tool-list freshness, and device state before claiming the idempotency key or invoking the tool. A failed precondition returns HTTP 409; a blocked tool returns 403; a missing confirmation returns 428; oversized arguments return 413.

The policy snapshot is available at `GET /api/mcp/uixt/policy`. The audit record links the request ID, tool, risk level, redacted arguments, selected device, MCP process generation, and before/after connection state. A device-state snapshot describes only what the Workbench knows; it is not a screenshot or a verified snapshot of the device's internal state.


## UIXT audit history

The Workbench retains UIXT audit details alongside its local run history. Query the local audit API with optional filters:

- `GET /api/mcp/uixt/audit`: paginated JSON records; default page size 100, maximum 5000.
- `GET /api/mcp/uixt/audit.csv`: CSV export, capped at 5000 records.
- Supported query parameters: `from`, `to` (ISO date/time), `tool` (substring), `risk`, `outcome`, `serial` (substring), and `limit` / `offset` for JSON pagination.

Records are sourced from completed and in-progress UIXT run history and include operation/request identity, tool, risk, outcome, timestamps, selected device, sanitized arguments, and before/after connection context. CSV cells are quoted and spreadsheet formula prefixes are neutralized. The API is served by the localhost-only Workbench server and responses are marked no-store.

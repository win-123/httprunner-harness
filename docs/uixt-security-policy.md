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


## UIXT screenshot retention and access

Image content blocks returned by UIXT MCP tools are extracted before run-history sanitization. PNG, JPEG and WebP images are stored under the Workbench user-data directory in `uixt-screenshots/images`; raw image bytes are not copied into the JSON run history. Each screenshot has a metadata record linking it to the run/operation/request, tool, selected device, persisted device session UUID and MCP process generation, and, for workflow operations, workflow and step IDs.

Local API endpoints (served only by the localhost Workbench server):

- `GET /api/mcp/uixt/screenshots`: list metadata; optional filters: `runId`, `operationId`, `workflowId`, `workflowStepId`, `sessionId`, `limit`, `offset`.
- `GET /api/mcp/uixt/screenshots/{id}`: retrieve image bytes with `nosniff` and `no-store` headers.
- `DELETE /api/mcp/uixt/screenshots/{id}`: delete the image and its metadata.

Storage is private to the local application data directory (directory mode 0700, files mode 0600), accepts only PNG/JPEG/WebP with matching file signatures, limits each image to 8 MiB and the collection to 250 MiB / 500 records, and prunes records older than 30 days. Screenshot capture is best-effort: a storage failure does not convert an otherwise successful device operation into a failed operation. The Workbench gallery previews, opens, and deletes saved images.


## UIXT device session lifecycle

Device sessions are persisted in `uixt-device-sessions.json` under the Workbench user-data directory. A session represents a device targeted by Workbench operations within one MCP process generation; it is an application operation context and does **not** claim that the physical device is continuously connected. It can be opened by explicit workflow device targeting as well as the Workbench device selector. Selecting a device opens a session. Selecting another device, stopping MCP, an MCP generation change, or application restart closes the previous session with a reason event. A refreshed device list can re-establish the selected device in the new MCP generation.

UIXT operation audit context and screenshot metadata use the persisted session UUID. Workflow steps resolve the same session for their target device and MCP generation.

Local API endpoints:

- `GET /api/mcp/uixt/sessions`: list sessions; optional filters: `serial`, `platform`, `status`, `limit`, `offset`.
- `GET /api/mcp/uixt/sessions/{id}`: retrieve one session.
- `GET /api/mcp/uixt/sessions/{id}/timeline`: retrieve the session and its ordered lifecycle events.

The session directory and metadata file are restricted to the local application user (directory mode 0700, file mode 0600). Active sessions are closed as `application-restarted` when the application starts, preventing stale sessions from appearing active after a crash or restart.


### Device disconnect and recovery behavior

A successful device scan is the authority for whether a previously selected device is still present. If the device is absent, its current session is closed with `device-no-longer-selected`; the intended device selection remains a recovery hint so a later successful scan can rebind it. When the device reappears, Workbench opens a new session rather than reviving the closed session. Clearing the device selection closes its active session explicitly.

When an MCP child process exits unexpectedly, Workbench immediately marks the device snapshot stale and closes sessions from that process generation with `mcp-process-exited`, before an automatic restart attempt. When a generation change is observed through a successful reconnect, any remaining active sessions from the previous generation are closed with `mcp-reconnected`. The next successful device scan may establish a new session for a device that is present. A failed scan or an interrupted operation blocks device operations until a fresh scan completes. Existing audit and screenshot records retain their original session UUID; they are never reassigned to the replacement session.

An operation that times out, loses the device transport, or otherwise has an uncertain result is marked `verification_required`. Workbench does not automatically replay it. The operator must inspect the device and record one of `confirmed_succeeded`, `confirmed_not_applied`, or `unresolved`; workflow recovery remains blocked while any step is unresolved or otherwise incomplete.



## UIXT cancellation and in-flight operations

Cancelling a workflow prevents subsequent steps from starting. It does not claim to interrupt an MCP tool call that is already executing: the workflow waits for that call to settle before releasing its device-operation lock. If the call completes successfully, that step remains recorded as succeeded and later steps are skipped. If the MCP transport closes, the process restarts, or the result otherwise becomes uncertain while the call is in flight, the step remains `verification_required`; cancellation does not downgrade that outcome to `cancelled`, and the step is never replayed automatically. The operator must verify the device-side result before recovery. Stopping the MCP service is a separate lifecycle action and bypasses the device-operation queue so it can stop the active request rather than waiting behind it.

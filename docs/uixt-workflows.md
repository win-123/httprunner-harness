# UIXT multi-step workflows

The Workbench exposes a local UIXT workflow API and a basic JSON editor in the UI.

## Definition

```json
{
  "name": "Login and inspect",
  "steps": [
    {
      "id": "step-1",
      "toolName": "tap",
      "arguments": { "x": 120, "y": 240 },
      "device": { "platform": "android", "serial": "emulator-5554" },
      "confirmHighRisk": false
    },
    {
      "id": "step-2",
      "toolName": "get_page_source",
      "arguments": {},
      "device": { "platform": "android", "serial": "emulator-5554" }
    }
  ]
}
```

A definition contains 1-100 uniquely identified steps. Steps run sequentially. A failed step prevents all later steps from running. Each step produces its own UIXT execution/audit record, and the workflow store persists state transitions atomically. Sensitive argument fields (passwords, tokens, cookies, credentials and similar keys) are redacted in workflow history and API snapshots; the in-memory executor still receives the original values.

## API

- `POST /api/mcp/uixt/workflows` starts a workflow.
- `GET /api/mcp/uixt/workflows` lists workflow history and current capacity.
- `GET /api/mcp/uixt/workflows/:id` reads a workflow.
- `POST /api/mcp/uixt/workflows/:id/pause` pauses at the next step boundary.
- `POST /api/mcp/uixt/workflows/:id/resume` resumes a paused workflow or retries a known-failed step.
- `POST /api/mcp/uixt/workflows/:id/cancel` requests cancellation. An in-flight device operation is allowed to finish; later steps are skipped.
- `POST /api/mcp/uixt/workflows/:id/steps/:stepId/verification` records a decision for an operation whose device-side outcome is uncertain.

## Safety and concurrency

The server re-checks MCP readiness, tool-list freshness, local block policy, risk classification, required confirmation, argument size, device-list freshness, the step's explicit device binding and MCP process generation immediately before every step. A workflow device binding is independent of the device currently selected in the device panel. Each step gets a fresh persistent idempotency request ID. Existing UIXT timeout and outcome-verification handling remains in effect.

Device-bound tool calls receive the step's explicit `platform` and `serial` arguments and are scheduled with a shared per-device lock. Operations targeting the same device (including manual Workbench calls) are serialized; different devices may run concurrently up to `HTTPRUNNER_HARNESS_UIXT_MAX_CONCURRENT_DEVICES` (default 2, maximum 8). Global operations such as device discovery and selection take an exclusive scheduler lock and cannot overlap device calls. This scheduler does not change the globally selected device in order to execute a workflow step.

A failure with a known non-execution result may be retried with Resume. A timeout, disconnect, or otherwise uncertain result moves the step to `verification_required`; Resume is blocked until a human checks the device and explicitly records `confirmed_succeeded`, `confirmed_not_applied`, or `unresolved`. Confirming success advances without replaying that step. Confirming that it was not applied permits an explicit retry. If the app exits during a step, the persisted record is marked interrupted and the in-flight step requires verification; it is never replayed automatically. For an interrupted historical workflow, verification is recorded for audit only; start a new workflow explicitly if more actions are required.

Pause and cancellation are cooperative at step boundaries and do not claim to interrupt a tool call already executing on the device. The concurrency setting can be lowered to 1 for environments that require fully serialized UIXT access. Configure `HTTPRUNNER_HARNESS_UIXT_MAX_CONCURRENT_DEVICES` to an integer from 1 to 8; the default is 2, and invalid values fall back to 2.

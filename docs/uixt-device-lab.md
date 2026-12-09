# UIXT device lab

The Workbench exposes a read-only device-lab snapshot at `GET /api/mcp/uixt/lab` and renders it below the device selector.

## What the lab reports

- MCP readiness and process generation.
- Latest Android/iOS device discovery time and freshness.
- Devices discovered in the current MCP generation, plus a previously selected device that is no longer present.
- Selected, online, offline, stale, and MCP-unavailable states.
- Per-device historical operation count, success rate, failure count, and average duration.

The default discovery freshness window is 30 seconds. The UI's periodic device scan refreshes the snapshot; an MCP generation change or stale scan never appears as healthy. The lab endpoint is read-only and does not invoke device actions.

## Health-check semantics

A successful `list_available_devices` scan confirms that the MCP discovery operation returned the device in its latest result. It is not a continuous transport ping, an Android/iOS OS-level diagnostic, or proof that a particular app is responsive. The existing **扫描设备** action is the non-destructive discovery check. Device-specific operation failures still mark device state stale and require a fresh scan before further device-bound calls.

No automatic tap, swipe, install, reset, or other potentially destructive action is used as a health probe. A future transport-level probe must be added only when the upstream UIXT protocol exposes a documented, non-mutating health operation.

## Concurrency and resilience tests

The automated suite stress-simulates five device identities with repeated operations. It asserts that the configured concurrency ceiling is respected and that no two operations for the same device overlap. Existing scheduler tests cover global exclusive barriers, queued operations, and same-device serialization. Device-lab tests cover stale discovery, MCP generation changes, unavailable MCP, empty discovery, and a selected device disappearing from the latest scan.

These are deterministic mocked/simulated tests. They do not replace validation with physical Android or iOS devices connected to a workstation.

## Batch verification report and issue tracking

The read-only `GET /api/mcp/uixt/device-report` endpoint returns a versioned JSON report built from persisted workflow history. Each workflow is represented as a batch; the report includes batch step counts, per-device success/failure/pending/verification counts, success rate, average step duration, and stable issue IDs in the form `workflowId:stepId`.

Failed, interrupted, and uncertain-outcome steps appear as issue records with their device, tool, status, category, timestamps, and any human verification decision. Once an uncertain step is explicitly verified and its workflow state is updated, the report reflects the new state on the next read. The endpoint does not mutate workflow state, retry steps, or run device commands.

Issue descriptions and verification notes are bounded and redact common credential-like key/value patterns. Treat exported reports as operational records nonetheless; do not add secrets to free-form notes.

Issue lifecycle is stored separately from workflow execution state in the application data directory. The Workbench can mark a report issue as `open`, `in_progress`, `resolved`, or `false_positive`; each change is atomically persisted with a bounded audit trail. Updates use the last-seen timestamp as an optimistic concurrency token, so a stale page cannot silently overwrite a newer operator decision. Closing an issue changes report counts and lifecycle metadata only: it never changes a workflow step's failed/verification-required status and never authorizes a retry. Reopening a closed issue is supported.

The issue API is `GET /api/mcp/uixt/issues` and `POST /api/mcp/uixt/issues/{workflowId}:{stepId}` with `status`, optional `note`, and `expectedUpdatedAt`. Notes are length-limited and credential-like key/value pairs are redacted before persistence. Issue state is independent of whether the source workflow remains in active memory.

## Reconnecting and safely recovering interrupted batches

After an application restart, a step that was running is marked `verification_required`. Reconnect the MCP service, refresh the tool definitions, scan devices in the current MCP process generation, and explicitly verify each uncertain step. `confirmed_succeeded` steps are retained as completed; `confirmed_not_applied` steps become eligible for a deliberate recovery. An unresolved or unverified step blocks recovery.

The **安全恢复** action is available only for an interrupted historical workflow whose remaining steps are pending or explicitly verified as not applied. The server rechecks MCP readiness, current device-discovery freshness/generation, tool availability, risk confirmation, argument size, device binding, and policy preconditions before adopting the workflow. Previously succeeded steps are skipped; only pending and explicitly verified-not-applied steps execute. A failed, interrupted, running, or verification-required step blocks this recovery path. Each resumed operation still passes through the ordinary per-device scheduler, request guard, audit, and MCP-generation fencing.

This is a guarded software recovery path tested with simulated workflow state. It does not assert that a physical device has reconnected or that a device-side action succeeded; the operator must scan and inspect the actual device before confirming an uncertain outcome.

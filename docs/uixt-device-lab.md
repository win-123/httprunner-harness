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

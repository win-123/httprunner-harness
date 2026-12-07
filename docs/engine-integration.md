# Execution engine and result integration

## Ownership boundaries

- `httprunner-runtime` owns the app-private runtime: platform selection, signed-manifest verification, download integrity, installation, health checks, and process creation.
- `engine-service` owns command allowlisting, argument validation, process lifecycle, output streaming, timeout, and cancellation.
- `result-model` converts upstream result artifacts into a stable UI-facing representation while retaining each original record.
- The Workbench owns workspace selection, run history, report discovery, and HTTP endpoints. It must not spawn `hrp` directly.

## Execution lifecycle

A run is created before process startup and remains active until the child process emits its close event. Cancellation requests signal the engine service; the run is not considered finished until process termination is observed. One active execution is currently allowed by the Workbench.

One-shot commands and managed services are different capabilities. Commands such as `run`, `convert`, and `report` may use the one-shot execution path when enabled. Long-running MCP or server processes require a separate supervisor with explicit start, health, stop, restart, and shutdown semantics; they must not be exposed through the one-shot command path.

## Result ingestion

- `summary.json` is parsed as a structured summary and its original object is retained as `raw`.
- JSON Lines output is parsed record-by-record. Non-JSON lines are preserved in the unparsed collection.
- A normalized field is populated only when its source field is present and has the expected type. Unknown upstream fields remain available in `raw`.
- Step `data` and `attachments` are retained. HttpRunner v5 request/response payloads are read from `data.req_resps`; validation results are read from `data.validators` and expose `check`, `assert`, `expect`, `msg`, `check_value`, and `check_result`.
- Native UI action results use `method`, `params`, and `options` (not a guessed `name` field); those payloads are normalized while the original action object remains in `raw`.
- Native validator outcomes use the upstream `pass` / `fail` values; the result model maps these to `passed` / `failed` without inferring from the testcase-level status.
- Correlation between `hrp.log` events and summary steps must use identifiers verified against fixtures from the pinned upstream version. Until such fixtures exist, logs are not silently joined by message text or array position.

## Report safety

Report discovery and reading are limited to the workspace `reports/` directory, approved extensions, and the configured size limit. Resolved paths must remain inside the workspace. A future report preview must render untrusted HTML in a sandboxed context rather than injecting it into the Workbench origin.

## Remaining validation

1. Add checked-in fixtures produced by the pinned HttpRunner commit for summary and log formats.
2. Verify field mappings and event-to-step correlation against those fixtures.
3. Exercise each enabled command with the managed binary on all supported operating systems.
4. Add managed-service supervision only after verifying the upstream MCP transport and shutdown behavior.
5. Complete signing-key and release configuration after implementation and CI work is stable.

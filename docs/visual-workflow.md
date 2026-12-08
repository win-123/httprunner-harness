# Visual workflow model

## Scope

The workflow model is a platform-neutral graph contract for the visual editor. It validates and plans workflow data; the workbench owns runtime orchestration. The current runtime adapter executes only linear chains of request nodes through the application-managed HttpRunner engine. Browser, mobile, and other node types remain unavailable until dedicated adapters are implemented.

## Schema v1

A workflow contains a stable id, display name, schema version, metadata, typed nodes, and directed edges. The initial node vocabulary is:

- `request`: API request step.
- `browser`: browser automation step.
- `mobile`: mobile device automation step.
- `wait`: explicit wait step.
- `assert`: assertion step.
- `extract`: extract a value into a variable.
- `reusable`: reference a reusable workflow component.

Node configuration remains JSON data. Unknown workflow, node, and configuration fields are preserved during normalization so importing newer or upstream HttpRunner fields does not silently discard them.

## Validation and planning

- Stable ids are limited to 1-64 safe characters.
- Workflows are limited to 200 nodes, 400 edges, and 1 MiB of serialized JSON by default.
- Edges must reference existing nodes and may not duplicate a source/target pair.
- Self-references and graph cycles are rejected in schema v1.
- The planner produces a deterministic topological order while retaining edge conditions and original node configuration.
- This plan is descriptive only; runtime capability checks and execution adapters must be implemented before a node type is advertised as executable.

## Compatibility policy

The model does not rewrite YAML/JSON testcase source or infer that every HttpRunner feature has a visual equivalent. Unsupported or unknown fields remain attached to the model and must be surfaced in a source view before any future round-trip export.


## Editor operations

The editor package exposes immutable graph operations in `src/editor.mjs`:

- Add, remove, reorder, and update nodes.
- Connect and disconnect edges.
- Every operation validates the resulting schema and graph before returning it.
- Removing a node also removes its incident edges; failed edits leave the input object unchanged.
- These operations are editing primitives only. They do not persist workflows or execute nodes.


## Workbench editor and persistence

The local workbench now provides a first editing surface for workflow documents:

- Create a blank workflow and add/remove/reorder supported node types.
- Connect and disconnect nodes; edit the underlying JSON directly when needed.
- Save, list, reload, and delete workflow documents through the local workbench API.
- Workflow documents are stored below the application's user-data directory, separate from the project workspace and run history.
- The store validates the workflow schema, limits documents to 1 MiB, accepts only safe workflow IDs, writes through a temporary file followed by rename, and rejects symlink entries.

API contract:

- `GET /api/workflows` — list workflow metadata.
- `POST /api/workflows` — create or save a workflow document.
- `GET /api/workflows/:id` — load one workflow.
- `PUT /api/workflows/:id` — update a workflow; URL and document IDs must match.
- `DELETE /api/workflows/:id` — delete one workflow.

The editor is a document and graph editor, not an execution engine. Node configuration remains schema-validated JSON; executing these nodes through the embedded HttpRunner runtime is a later integration stage.

## Editor stage 2

The workbench editor now also provides:

- A node canvas showing each node, its type, stable ID, and incoming/outgoing connections. Selecting a card selects the corresponding node; this is a structured graph view, not freeform drag-and-drop.
- A node properties editor for the title and JSON configuration object. Existing configuration keys are retained when the user edits the JSON object explicitly.
- An edge-condition editor. Conditions are limited to 500 characters by the schema and remain descriptive metadata until a runtime adapter defines their semantics.
- JSON file import and export in the browser. Imports are limited to 1 MiB and remain subject to the server-side schema validator when saved.

The editor still does not execute workflow nodes. In particular, the canvas does not imply that browser/mobile/request node adapters or conditional branching are implemented.



## Execution adapter stage 1: capability preflight

The workbench exposes `GET /api/workflow-capabilities` and `POST /api/workflows/preflight`. Preflight is non-executing: it validates the workflow and reports whether it fits the currently connected adapter subset.

Current adapter contract:

- `request` is conditionally supported when `config.testcase` names a normalized, workspace-relative `.yaml`, `.yml`, or `.json` HttpRunner testcase. The planned operation maps to the existing application-managed `hrp run <testcase> --log-json` command.
- The first adapter subset accepts only a single linear chain of request nodes. Branches, merges, disconnected graphs, and conditional edges are blocked.
- `browser`, `mobile`, `wait`, `assert`, `extract`, and `reusable` remain blocked until dedicated adapters and semantics are implemented.
- Preflight does not start a process, modify the workflow, or claim that a workflow has executed. Actual workflow orchestration and per-step result aggregation remain subsequent work.


## Sequential request workflow execution

The workbench now exposes `POST /api/workflows/run`. The server reruns execution preflight and rejects unsupported graphs before creating a run. The first execution runner supports only the preflight-approved linear chain of request nodes.

Execution behavior:

- Each request node resolves its testcase through the workbench workspace resolver, including realpath containment checks, before the managed engine is invoked.
- Nodes execute sequentially through the application's managed `HttpRunnerEngineService.executeCommand("run", ...)`; no shell command string or system PATH lookup is used.
- The first failed, timed-out, or errored node stops the chain. Remaining nodes are recorded as skipped.
- Cancellation uses the existing run cancellation endpoint and abort signal. The current node is stopped by the engine service; remaining nodes are skipped.
- Run events include node start, node status, node logs, node completion, and overall completion. Per-node status, timing, exit code, and safe error summaries are persisted in run history.
- A successful preflight is not a guarantee that the testcase itself will pass. The runtime must be initialized and the testcase must be valid and runnable.

This stage does not add branching, retries within a workflow, browser/mobile workflow nodes, or workflow-level conditional semantics.


## Workflow execution diagnostics and history

Workflow executions use the shared run-history and event-stream APIs. The history view identifies workflow runs by workflow name and expands a node-level result list containing status, testcase path, duration, exit code, and a sanitized error message when available. Live events are correlated to the originating node ID, so output from different request nodes remains distinguishable.

The persisted node result list is bounded by the run-history serializer and sensitive values in error/output strings are redacted using the same sanitizer as ordinary run output. Legacy non-workflow history records do not gain workflow-only fields. The run detail endpoint also returns the latest retained workflow events and combined output.

This diagnostic view is observational: it does not change retry semantics. Re-running a workflow as a first-class saved-workflow operation remains a separate capability.


## Workflow rerun and node-level debugging

Completed workflow history entries now expose two rerun actions:

- **Rerun full workflow** loads the currently saved workflow document and executes it from the first node.
- **Rerun from this node** is offered only for a request node recorded as failed or timed out. The runner replays every preceding request, extract, and assert step in workflow order to rebuild the in-memory variable context, then executes the selected node and remaining linear suffix. Replayed prefix results are marked `contextRebuilt: true`; they are actual executions, not skipped placeholders.
- Each rerun stores its parent run ID, mode, and optional start node ID. History displays the relationship so attempts can be compared and traced.
- The API rejects unfinished/non-workflow source runs, missing saved workflow documents, unsupported current workflow definitions, and start nodes that were not failed/timed out in the source run or are absent from the current executable plan.
- Reruns deliberately use the **currently saved** workflow version, not an unsaved editor draft or a hidden copy of the original definition. The UI confirms this before starting. Save the editor first when its latest changes should be used.
- Cancellation continues to use the shared run cancellation endpoint and managed engine abort signal. A rerun is still subject to the single-active-run guard.

The node-level rerun is a workflow-level restart from a selected request node, not an attempt to resume an in-flight HttpRunner process or restore variables/session state from persisted history. Earlier steps are re-executed to reconstruct context; this can repeat network requests, mutate remote state, or trigger other side effects. Users should account for idempotency before rerunning. Prefix failures stop the rerun before the selected node. Extracted values remain in memory only and are not persisted to run history.


## Workflow extraction and assertions

The sequential executor now supports three node types in a linear workflow:

- **Request** runs a workspace-relative YAML/JSON testcase through the managed HttpRunner engine and requests HttpRunner's `--save-tests` summary. The executor locates the `hrp_summary.json` path from structured engine logs, validates that the file is inside the workspace, and reads each step's `export_vars` through the result model. It does not assume extracted values are emitted as console log records.
- **Extract** uses `config.mappings` to copy a dotted property path from an earlier request node's extracted values into a named workflow variable. Example:

```json
{
  "mappings": [
    { "name": "accessToken", "fromNodeId": "login", "path": "access_token" }
  ]
}
```

- **Assert** checks a previously available workflow variable. Supported operators are `exists`, `truthy`, `equals`, `notEquals`, and `contains`. Example:

```json
{
  "variable": "statusCode",
  "operator": "equals",
  "expected": 200
}
```

Assertion and extraction nodes produce ordinary per-node execution results. A missing extraction path or failed assertion stops the workflow and marks later nodes skipped. Only bounded, safe property paths and built-in comparison operators are accepted; no user-supplied JavaScript or expression evaluation is executed.

Extracted values remain in memory for the duration of the workflow run. Run history stores extracted variable names and node statuses, not their values, to avoid persisting tokens or other response data.  Browser, Mobile, Wait, and reusable-workflow adapters remain unavailable, and conditional graph edges are still not executable.


## Workflow context injection into downstream testcases

Workflow variables produced by request extraction or extract nodes are now injected into each subsequent request testcase before it is passed to the managed HttpRunner runtime:

- The workbench creates a private, uniquely named temporary testcase overlay beside the source testcase, preserving relative references to nearby data files. The original testcase is never edited.
- Both JSON and YAML testcases are parsed with structured parsers. The overlay merges workflow context into `config.variables`; workflow values take precedence over same-named testcase defaults, while unrelated testcase variables are preserved.
- The overlay is passed to the existing managed `hrp run` command using a workspace-relative path. It is removed after execution, including failed or cancelled executions. The temporary `hrp_summary.json` used to retrieve extracted values is also removed after parsing.
- Overlay creation rejects paths outside the workspace, malformed or non-object testcase configuration, unsafe variable names, non-JSON values, more than 100 context variables, and testcase/overlay content above 1 MiB.
- Temporary files are created with owner-only permissions. Variable values are not written to workflow history or node results; only variable names are retained. If captured HttpRunner stdout exceeds 1 MiB, the request result is marked as truncated and dependent extraction nodes fail explicitly rather than silently using incomplete output.

This makes sequential API testcases context-aware without requiring an undocumented HttpRunner CLI variable flag. CI now builds the pinned HttpRunner source and exercises the real `hrp` executable through the managed runtime manager, including JSON/YAML variable injection, summary-based token extraction, downstream token transfer, failed-run cleanup, and source-file preservation. This validates the pinned CLI integration path; it does not yet prove that a published signed production runtime release is available or that every upstream testcase feature has been exercised. Context injection currently targets testcase-level `config.variables`; it does not claim to rewrite arbitrary embedded references, global project configuration, or external data files.

# Visual workflow model

## Scope

The workflow model is a platform-neutral graph contract for the visual editor. It is deliberately separate from the HttpRunner execution engine: it validates and plans workflow data but does not pretend to execute browser, mobile, or request nodes.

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
